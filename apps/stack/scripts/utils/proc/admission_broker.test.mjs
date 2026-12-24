// @happier-test-preparation source
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { chmod, copyFile, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import net, { createConnection, createServer, Socket } from 'node:net';
import { syncBuiltinESMExports } from 'node:module';
import childProcessForDisk, { spawn, spawnSync } from 'node:child_process';
import fs, { closeSync, openSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { brokerAddress, createAdmissionBroker, readAdmissionMemorySample } from './admission_broker.mjs';
import { connectAdmissionBroker, projectExactAdmission, requestAdmissionSample, runAdmittedTask, runAdmissionClient, runAdmissionCommand, watchAdmissionSamples, setCommitAdmissionDiskIdle } from './admission_client.mjs';
import { revisionInstallDir, revisionInstallDiskDemand } from '../../build/source_revision_install.mjs';
import * as admissionMemory from './admission_memory.mjs';
import { slotAddress } from './admission_socket.mjs';
import { focusedIdleDirectories, focusedSourceDirectory, focusedSourceIndexFile, focusedSourceScopeFile, publishFocusedWorktree } from '../dev_targets/focused_worktree_pool.mjs';
import { tryWorkspaceBuildResources, withWorkspaceBuildResources } from './workspace_build_admission.mjs';
import { callerHoldsWorkspaceBundleLock, createWorkspaceBundleLockPriorityScope, observeWorkspaceBundleLockPriority } from '../../../../../packages/cli-common/workspaceBundleLock.mjs';
import { DEFAULT_FILE_CHANGE_CATCH_UP_MS } from '../../../../../packages/cli-common/fileChangeObserver.mjs';
import { admitWorkerDiskBudget, inspectWorkerDiskBudget, workerDiskAdditionalBytes } from '../dev_targets/worker_disk_budget.mjs';
import { HEAVYWEIGHT_COMMAND_RESOURCES, resolveAdmissionCpuCost, resolveColdAdmissionCpuCost } from '../dev_targets/command_resources.mjs';
import { createLoadSentinel } from '../../perf/load-sentinel.mjs';
import { withPatchedProcessEnv } from '../../testkit/core/env_scope.mjs';
import { buildNativeAdmissionFixtureEnv } from '../../testkit/core/native_admission_fixture.mjs';
import { postBoardEntry } from '../../../../../scripts/board/postBoardEntry.mjs';

const linux = { skip: process.platform !== 'linux' };

// In-process CLI calls and their children share a simulated host. Inheriting
// the outer worker's floor would block them forever on the fixture's memory.
{
  const fixtureEnv = buildNativeAdmissionFixtureEnv();
  delete fixtureEnv.HAPPIER_ADMISSION_HOST_DISK_FLOOR_BYTES;
  const inherited = Object.entries(process.env).filter(([key]) => !Object.hasOwn(fixtureEnv, key));
  for (const [key] of inherited) delete process.env[key];
  test.after(() => Object.assign(process.env, Object.fromEntries(inherited)));
}

test('admission catalog has a finite cold worker bound for every class', () => {
  for (const [className, spec] of Object.entries(HEAVYWEIGHT_COMMAND_RESOURCES)) {
    assert.notEqual(spec.cpuCores, 'host', className);
    assert.ok(Number.isSafeInteger(resolveColdAdmissionCpuCost(className)), className);
    assert.ok(resolveColdAdmissionCpuCost(className) > 0, className);
  }
  assert.ok(Number.isSafeInteger(resolveAdmissionCpuCost('unclassified')));
});

test('all admission classes deliver the same worker limit they reserve and size exact CPU history', linux, async t => {
  const gib = 1024 * 1024;
  const { root, broker } = await fixture(t, { cpuCores: 128, readCpuPressure: () => 0,
    readMemory: () => ({ availableMemoryKiB: 100 * gib, totalMemoryKiB: 100 * gib }) });
  const entry = 'node exact-worker-budget-fixture.mjs';
  const key = JSON.stringify(['cpu-millicores/validation', '.', entry, []]);
  await writeFile(join(root, 'identity-kernel-peaks.json'), JSON.stringify({ [key]: [1200] }));
  for (const className of Object.keys(HEAVYWEIGHT_COMMAND_RESOURCES)) {
    for (const [cmd, expected] of className === 'validation'
      ? [[entry, 2], ['node new-worker-budget-fixture.mjs', resolveColdAdmissionCpuCost(className)]]
      : [[entry, resolveColdAdmissionCpuCost(className)]]) {
      const result = await runAdmittedTask({ root, className, entry: cmd,
        component: '.', floorKiB: HEAVYWEIGHT_COMMAND_RESOURCES[className].memoryKiB,
        env: { GOMAXPROCS: '100', HAPPIER_VITEST_MAX_WORKERS: '100', VITEST_MAX_WORKERS: '100' },
        readJobPeakKiB: () => null, repoDir: root, cacheBaseDir: root }, env => {
        assert.equal(broker.status().reservedCpuCores, expected, className + ': ' + cmd);
        assert.equal(env.GOMAXPROCS, String(expected));
        assert.equal(env.HAPPIER_VITEST_GOVERNOR_MAX_WORKERS, String(expected));
        assert.equal(env.HAPPIER_VITEST_MAX_WORKERS, String(expected));
        assert.equal(env.VITEST_MAX_WORKERS, String(expected));
        assert.equal(env.npm_config_child_concurrency, String(expected));
        return 0;
      });
      assert.equal(result, 0);
      await requestAdmissionSample(root);
    }
  }
});

test('retained legacy CPU requests take the class bound in original queue order', { ...linux, timeout: 6000 }, async t => {
  const className = 'gate-entry-loads';
  const coldCores = resolveColdAdmissionCpuCost(className);
  let availableMemoryKiB = 0;
  const { root } = await fixture(t, { cpuCores: 12, readMemory: () => ({ availableMemoryKiB, totalMemoryKiB: 100 }) });
  const entry = 'node retained-gate-entry-fixture.mjs';
  const key = JSON.stringify(['cpu-millicores/' + className, '.', entry, []]);
  await writeFile(join(root, 'identity-kernel-peaks.json'), JSON.stringify({ [key]: [8000] }));
  const mappings = t.mock.method(console, 'warn', () => {});
  const now = Date.now();
  const acquireLegacy = (arrival, cpu) => acquire(root, 60, t, {
    resourceClass: className, component: '.', entry, arrivedAt: arrival, ...cpu,
  });
  const hostWaiter = await acquireLegacy(now - 2, { cpuCost: 'host' });
  const numericWaiter = await acquireLegacy(now - 1, { cpuCost: 12 });
  const explicitWaiter = await acquireLegacy(now, { cpuCost: coldCores, requestedCpuCores: 'host' });
  assert.equal((await requestAdmissionSample(root)).waitingCount, 3);

  availableMemoryKiB = 70;
  await requestAdmissionSample(root);
  const host = await hostWaiter.admit();
  assert.equal(host.admitted.cpuCores, coldCores, 'legacy host uses the catalog bound even with larger learned history');
  assert.equal(host.admitted.workers, coldCores);
  await host.release();
  const numeric = await numericWaiter.admit();
  assert.equal(numeric.admitted.cpuCores, coldCores, 'oversized numeric declarations use the same bound');
  assert.equal(numeric.admitted.workers, coldCores);
  await numeric.release();
  const explicit = await explicitWaiter.admit();
  assert.equal(explicit.admitted.cpuCores, coldCores, 'oversized legacy caller overrides use the same bound');
  await explicit.release();

  assert.deepEqual(mappings.mock.calls.map(call => JSON.parse(call.arguments[0])), [
    { event: 'admission-legacy-cpu-mapped', className, cpuCost: 'host', cpuCores: coldCores },
    { event: 'admission-legacy-cpu-mapped', className, cpuCost: 12, cpuCores: coldCores },
    { event: 'admission-legacy-cpu-mapped', className, cpuCost: 'host', cpuCores: coldCores },
  ]);
});

test('a head past its learned runtime still admits a fitting job before protected FIFO starts', { ...linux, timeout: 6000 }, async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const className = 'validation';
  const validationCores = resolveColdAdmissionCpuCost(className);
  const { root } = await fixture(t, { cpuCores: 2 * validationCores - 1, readCpuPressure: () => 0 });
  const history = JSON.stringify([className, '.', 'node prior-validation.mjs', []]);
  await writeFile(join(root, 'identity-durations.json'), JSON.stringify({ [history]: [500, 1000] }));
  const blocker = await (await acquire(root, 20, t, { className, cpuCost: validationCores })).admit();
  const head = await acquire(root, 20, t, { className, cpuCost: validationCores, arrivedAt: now });
  assert.equal((await requestAdmissionSample(root)).waitingCount, 1, 'the head needs the occupied cores');
  now += 1001;
  const follower = await acquire(root, 20, t, { className: 'focused-validation', cpuCost: 1, arrivedAt: now });
  const sample = await requestAdmissionSample(root);
  assert.equal(sample.waitingCount, 1, 'learned job duration cannot start protected FIFO early');
  assert.equal(sample.activeCount, 2);
  const short = await follower.admit();
  await blocker.release();
  const leading = await head.admit();
  await short.release();
  await leading.release();
});

test('a producer past its learned duration beyond achievable memory does not serialize fitting validation jobs', { ...linux, timeout: 6000 }, async t => {
  const gib = 1024 * 1024;
  const clock = captureRecoveryClock(t);
  const now = Date.now();
  let availableMemoryKiB = 0;
  const { root } = await fixture(t, { cpuCores: 12, readCpuPressure: () => 0,
    readMemory: () => ({ availableMemoryKiB, totalMemoryKiB: 20 * gib }) });
  const className = 'source-bundle';
  const history = JSON.stringify([className, '.', 'node prior-source-bundle.mjs', []]);
  await writeFile(join(root, 'identity-durations.json'), JSON.stringify({ [history]: [1000] }));
  const producer = await acquire(root, 19 * gib, t, { className, arrivedAt: now - 60_000 });
  const first = await acquire(root, 4 * gib, t, { className: 'validation', cpuCost: 2 });
  const second = await acquire(root, 4 * gib, t, { className: 'validation', cpuCost: 2 });
  assert.equal((await requestAdmissionSample(root)).waitingCount, 3);

  availableMemoryKiB = 18 * gib;
  await clock.tick();
  const sample = await requestAdmissionSample(root);
  assert.equal(sample.activeCount, 2, 'both validation jobs fit simultaneously outside the unachievable producer floor');
  assert.equal(sample.waitingCount, 1);
  const firstSlot = await first.admit();
  const secondSlot = await second.admit();

  availableMemoryKiB = 19 * gib;
  await firstSlot.release();
  await secondSlot.release();
  const producerSlot = await producer.admit();
  await producerSlot.release();
});

const emergencyKiB = 10_000_000_000 / 1024;

test('an overdue web export yields until its host floor fits and keeps its turn', { ...linux, timeout: 6000 }, async t => {
  const gib = 1024 * 1024;
  const clock = captureRecoveryClock(t);
  const holderPid = 23000;
  let holderResidentKiB = 0;
  let hostAvailableMemoryKiB = emergencyKiB + 5 * gib;
  const { root } = await fixture(t, { cpuCores: 3, readCpuPressure: () => 0,
    readSlotWorkingSetKiB: pid => pid === holderPid ? holderResidentKiB : null,
    readMemory: () => ({ availableMemoryKiB: 60 * gib, totalMemoryKiB: 100 * gib,
      hostAvailableMemoryKiB, hostTotalMemoryKiB: 100 * gib }) });
  const running = await (await acquire(root, 2 * gib, t, { className: 'validation', cpuCost: 1, pid: holderPid })).start();
  holderResidentKiB = 2 * gib;
  const webExport = await acquire(root, 32 * gib, t, { className: 'source-web-export', cpuCost: 2,
    entry: 'node apps/stack/scripts/build/build_source_web_ui.mjs',
    autoHostMemoryFloorKiB: 70 * gib, arrivedAt: Date.now() - headReservationDelayMs });
  await clock.tick();
  const blocked = await requestAdmissionSample(root);
  assert.equal(blocked.achievableHostAvailableMemoryKiB, emergencyKiB + 7 * gib);
  assert.equal(blocked.head, null, 'even draining the active holder cannot fund a serial export');
  const fitting = await (await acquire(root, 2 * gib, t, { className: 'validation', cpuCost: 2, noWait: true })).admit();
  const newer = await acquire(root, 2 * gib, t, { className: 'validation', cpuCost: 2 });
  const waiting = await requestAdmissionSample(root);
  assert.equal(waiting.activeCount, 2, 'fitting work can run below the producer threshold');
  assert.equal(waiting.waitingCount, 2);

  hostAvailableMemoryKiB = 70 * gib;
  await fitting.release();
  const exportSlot = await webExport.admit(async () => {
    const pending = await requestAdmissionSample(root);
    assert.equal(pending.hostAvailableMemoryKiB, 70 * gib);
    assert.equal(pending.waitingCount, 1, 'the overdue producer takes the first offer after recovery');
  });
  await exportSlot.release();
  await (await newer.admit()).release();
  await running.release();
});

test('a queue-first submission takes the next safe grant ahead of overdue work', { ...linux, timeout: 6000 }, async t => {
  let diskReady = false;
  const { root } = await fixture(t, { cpuCores: 12, readCpuPressure: () => 0,
    admitDisk: () => ({ admitted: true }),
    checkDisk: ({ className }) => className === 'full-validation' && !diskReady
      ? { admitted: false, waitingForReservations: true } : { admitted: true } });
  const running = await (await acquire(root, 80, t)).admit();
  const arrivedAt = Date.now() - headReservationDelayMs;
  const overdue = await acquire(root, 40, t, { className: 'focused-validation', arrivedAt });
  const first = await acquire(root, 70, t, { className: 'full-validation', queueFirst: true });
  const status = await requestAdmissionSample(root, { kind: 'sample', includeQueue: true });
  assert.equal(status.activeCount, 1);
  assert.equal(status.waitingCount, 2);
  assert.equal(status.head?.minimumFloorKiB, 70);
  assert.equal(status.head?.queueFirst, true);
  assert.equal(status.queue.waiting[0].queueFirst, true);
  assert.equal(status.queue.oldestEligibleAgeMs, status.queue.sampledAt - arrivedAt,
    'a younger priority head must not hide the age of an eligible ordinary waiter');

  await running.release();
  const probe = await acquire(root, 1, t, { noWait: true });
  assert.equal((await probe.next()).reason, 'HSTACK_CPU_BUSY');
  const blocked = await requestAdmissionSample(root);
  assert.equal(blocked.activeCount, 0, 'disk reservations still prevent a queue-first grant');
  assert.equal(blocked.waitingCount, 2);

  diskReady = true;
  const trigger = await acquire(root, 50, t, { noWait: true });
  await trigger.next();
  const preferred = await first.admit();
  assert.equal((await requestAdmissionSample(root)).waitingCount, 1);
  await preferred.release();
  await (await overdue.admit()).release();
});

test('workspace-blocked overdue commit checks let unrelated work start and keep their original turn',
  { ...linux, timeout: 6000 }, async t => {
  const holders = [];
  t.after(() => Promise.all(holders.map(holder => holder.release())));
  const { root } = await fixture(t, { cpuCores: 12, readCpuPressure: () => 0, admitDisk: () => ({ admitted: true }) });
  const workspacePaths = Array.from({ length: 4 }, (_, index) => join(root, `commit-workspace-${index}.lock`));
  const [path, ...alternativePaths] = workspacePaths;
  const gate = { className: 'gate-entry-loads', resourceClass: 'gate-entry-loads',
    locks: [{ path, alternativePaths, kind: 'workspace' }] };
  for (const workspacePath of workspacePaths) {
    const holder = await tryWorkspaceBuildResources({ locks: [{ path: workspacePath, kind: 'workspace' }], env: {} });
    assert.equal(holder.acquired, true);
    holders.push(holder);
  }

  const oldest = await acquire(root, 30, t, { ...gate, arrivedAt: Date.now() - headReservationDelayMs - 1000 });
  assert.equal((await oldest.next()).kind, 'reserved');
  oldest.socket.write(JSON.stringify({ kind: 'resources-busy' }) + '\n');

  const blocked = await requestAdmissionSample(root, { kind: 'sample', includeQueue: true });
  assert.equal(blocked.queue.oldestEligibleAgeMs, null, 'a workspace-blocked offer cannot hold the next grant');
  assert.deepEqual(blocked.queue.waiting.map(row => row.waitCheck), ['publication-blocked'],
    'all publication alternatives are held when the broker checks the busy acknowledgement');
  const small = await (await acquire(root, 10, t, { className: 'validation', noWait: true })).admit();
  assert.equal(blocked.activeCount, 0);
  assert.equal(blocked.head, null);
  assert.equal(blocked.unreservedCpuCores, 12);
  assert.equal(blocked.unreservedMemoryKiB, 100);

  const younger = await acquire(root, 30, t, { ...gate, arrivedAt: Date.now() - headReservationDelayMs });
  assert.equal((await younger.next()).kind, 'reserved');
  younger.socket.write(JSON.stringify({ kind: 'resources-busy' }) + '\n');
  await requestAdmissionSample(root);

  await holders.pop().release();
  const started = await oldest.admit(async () => {
    const next = await requestAdmissionSample(root);
    assert.equal(next.waitingCount, 1, 'the younger gate waits for the original overdue offer to confirm readiness');
    assert.equal(next.activeCount, 2, 'the original gate has an offer beside the already admitted small test');
  });
  const next = await younger.admit();
  await small.release();
  await started.release();
  await next.release();
});

test('status flags each admitted slot past four times its own recorded p99 and never releases it', linux, async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const { root, broker } = await fixture(t);
  const duration = { durationClass: 'targeted-validation', p99DurationMs: 100 };
  await (await acquire(root, 1, t, duration)).admit();
  await (await acquire(root, 1, t, duration)).admit();
  await (await acquire(root, 1, t, { durationClass: 'validation', p99DurationMs: 1000 })).admit();
  await (await acquire(root, 1, t)).admit();
  await (await acquire(root, 1, t, { className: 'compilation', ...duration })).admit();

  const initially = await requestAdmissionSample(root);
  assert.deepEqual({
    untilOverrunMs: initially.nextOverrunAt - now,
    unavailable: initially.durationHistoryUnavailableCount,
  }, { untilOverrunMs: 401, unavailable: 2 }, 'missing and cross-class durations cannot support an alert');
  now += 400;
  assert.deepEqual((await requestAdmissionSample(root)).overruns, []);
  now += 1;
  const first = await requestAdmissionSample(root);
  assert.equal(first.overruns.length, 2);
  assert.equal(new Set(first.overruns.map(slot => slot.slotId)).size, 2);
  assert.ok(first.overruns.every(slot => slot.durationClass === duration.durationClass && slot.p99DurationMs === 100 && slot.ageMs === 401));
  assert.deepEqual(broker.status().overruns, first.overruns);
  assert.equal(first.activeCount, 5, 'overrun reporting never releases a reservation or stops the job');
  assert.equal(first.durationHistoryUnavailableCount, 2, 'no-history jobs remain explicitly observable without an invented threshold');
  const posts = [];
  const board = join(root, 'HANDOFF.md');
  const notice = join(root, 'notice.md');
  await writeFile(board, '# Fixture board\n');
  const sentinel = createLoadSentinel({ repoDir: root, graphs: [], signal: t.signal,
    readAdmissionSamples: async () => [{ target: 'fixture', ...await requestAdmissionSample(root) }],
    post: async post => {
      await writeFile(notice, post);
      await postBoardEntry(board, notice);
      posts.push(post);
    } });
  await sentinel.request();
  await sentinel.request();
  assert.equal(posts.length, 0, 'a broker flag with no blocked waiters stays off the board');
  const ledger = JSON.parse(await readFile(join(root, '.project/tmp/load-sentinel/OVERRUNS.json'), 'utf8'));
  assert.deepEqual(ledger.active.map(row => row.slotId).sort(), first.overruns.map(slot => slot.slotId).sort(),
    'each flagged slot is recorded in the sentinel ledger');
});

test('reports idle admitted jobs without flagging slow busy jobs or releasing slots', linux, async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  t.mock.timers.enable({ apis: ['setInterval'] });
  const cpuUsec = new Map([[101, 0], [102, 0], [103, 0]]);
  const { root } = await fixture(t, { readSlotCpuUsageUsec: pid => cpuUsec.get(pid) ?? null });
  const minute = 60_000;
  const history = JSON.stringify(['compilation', 'apps/cli', 'pnpm run typecheck:local', []]);
  await writeFile(join(root, 'identity-durations.json'), JSON.stringify({ [history]: [2 * minute, 20 * minute] }));
  const requester = { component: 'apps/ui', entry: 'pnpm run test' };
  const load = slot => acquire(root, 1, t, { ...requester, ...slot }).then(waiter => waiter.admit());
  const idle = await load({ pid: 101, entry: 'bash echo private-fixture-label' });
  await load({ pid: 102 });
  await load({ pid: 103, className: 'compilation', entry: 'pnpm run typecheck:local' });
  await load({ pid: 104 });
  const advance = mins => {
    for (let i = 0; i < mins; i++) {
      now += minute;
      cpuUsec.set(102, cpuUsec.get(102) + 600_001);
      t.mock.timers.tick(minute);
    }
  };

  advance(31);
  // No caller has requested a sample yet. The diagnostic still reaches disk.
  const log = join(root, 'stalled-slot-cpu.jsonl');
  const events = async () => (await readFile(log, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual((await events()).map(row => row.pid), [101], 'the log is written before any snapshot request');
  const first = await requestAdmissionSample(root);
  assert.deepEqual(first.stalledJobs.map(({ pid, className, ageMs, requester }) =>
    ({ pid, className, ageMs, requester })), [{ pid: 101, className: 'validation', ageMs: 31 * minute,
      requester: { component: 'apps/ui', entry: 'bash' } }]);
  assert.equal(first.activeCount, 4);

  advance(9);
  const learnedBoundary = await requestAdmissionSample(root);
  assert.deepEqual(learnedBoundary.stalledJobs.map(row => row.pid), [101], 'exactly twice the learned maximum stays clear');
  advance(1);
  const rows = await events();
  assert.deepEqual(rows.map(row => row.pid), [101, 103], 'log transitions are default-on and each idle episode logs once');
  assert.equal(rows[0].requester.entry, 'bash');
  assert.equal(rows[1].requester.entry, 'pnpm run typecheck:local');
  const snapshot = await requestAdmissionSample(root);
  assert.deepEqual(snapshot.stalledJobs.map(row => [row.pid, row.className]), [[101, 'validation'], [103, 'compilation']]);
  assert.equal(snapshot.activeCount, 4);
  assert.equal(snapshot.unreservedCpuCores, first.unreservedCpuCores);

  cpuUsec.set(101, 60_000_000);
  advance(1);
  assert.deepEqual((await requestAdmissionSample(root)).stalledJobs.map(row => row.pid), [103]);
  await idle.release();
});

test('idle reporting uses a job’s own history without shortening stall settlement', linux, async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  t.mock.timers.enable({ apis: ['setInterval'] });
  const minute = 60_000;
  let cpuUsec = 0;
  const { root } = await fixture(t, { readSlotCpuUsageUsec: () => cpuUsec });
  const resourceClass = 'focused-validation';
  const projects = ['packages/tests'];
  const entry = 'vitest';
  const knownIdentity = JSON.stringify([resourceClass, '.', entry, projects]);
  const unrelatedIdentity = JSON.stringify([resourceClass, '.', entry, ['apps/ui']]);
  await writeFile(join(root, 'identity-durations.json'), JSON.stringify({
    [knownIdentity]: [12 * minute, 20 * minute],
    [unrelatedIdentity]: [24 * 60 * minute],
  }));
  const terminalSignals = [];
  const write = Socket.prototype.write;
  t.mock.method(Socket.prototype, 'write', function (chunk, ...args) {
    if (typeof chunk === 'string' && chunk.includes('"kind":"slot-stalled"')) terminalSignals.push(JSON.parse(chunk));
    return write.call(this, chunk, ...args);
  });
  const known = await (await acquire(root, 1, t, { resourceClass, component: '.', entry, projects, pid: 101 })).start();
  await known.report({ kind: 'slot-started', canSettleStall: true });
  const unknown = await (await acquire(root, 1, t, { resourceClass, component: '.', entry, projects: ['apps/cli'], pid: 102 })).start();
  for (let elapsed = 0; elapsed < 41; elapsed++) {
    now += minute;
    cpuUsec += 1_000;
    t.mock.timers.tick(minute);
  }
  const snapshot = await requestAdmissionSample(root);
  assert.deepEqual(snapshot.stalledJobs.map(({ slotId, learnedMaxMs }) => ({ slotId, learnedMaxMs })), [
    { slotId: known.admitted.slotId, learnedMaxMs: 20 * minute },
  ]);
  assert.equal(snapshot.activeCount, 2);
  assert.deepEqual(terminalSignals, []);
  await known.release();
  await unknown.release();
});

for (const { className, learnedHistory } of [
  { className: 'validation', learnedHistory: true },
  { className: 'validation', learnedHistory: false },
  { className: 'gate-entry-loads', learnedHistory: false },
]) test(`a silent ${className} job ${learnedHistory ? 'with' : 'without'} duration history settles only after progress stops`, { ...linux, timeout: 12_000 }, async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  t.mock.timers.enable({ apis: ['setInterval'] });
  let cpuUsec = 0;
  const { root } = await fixture(t, { readSlotCpuUsageUsec: () => cpuUsec });
  const minute = 60_000;
  const history = JSON.stringify([className, '.', 'vitest', []]);
  if (learnedHistory) await writeFile(join(root, 'identity-durations.json'), JSON.stringify({ [history]: [20 * minute] }));
  const vitest = join(root, 'vitest');
  const ready = join(root, 'ready');
  const stopped = join(root, 'stopped');
  const lock = join(root, 'worktree-3.lock');
  await writeFile(vitest, `#!/usr/bin/env node
const { writeFileSync } = require('node:fs');
process.stdin.on('data', () => process.stdout.write('test progress\\n'));
process.on('SIGTERM', () => { writeFileSync(${JSON.stringify(stopped)}, String(process.pid)); process.exit(0); });
writeFileSync(${JSON.stringify(ready)}, String(process.pid));
setInterval(() => {}, 1e6);
`);
  await chmod(vitest, 0o700);
  const child = spawn(process.execPath, [
    fileURLToPath(new URL('./admission_client.mjs', import.meta.url)), '--run', `--root=${root}`,
    `--class=${className}`, '--floor-kib=75', '--machine=fixture', `--repo=${root}`,
    `--workspace-locks=${JSON.stringify([{ path: lock }])}`,
    '--identity-arg=pnpm', '--identity-arg=--dir', '--identity-arg=apps/cli',
    '--identity-arg=exec', '--identity-arg=vitest', '--identity-arg=run',
    '--', vitest, 'run',
  ], { stdio: ['pipe', 'pipe', 'pipe'] });
  const exited = once(child, 'close');
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  try {
    while (!(await lstat(ready).catch(() => null))) {
      assert.equal(child.exitCode, null, stderr);
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    await lstat(lock);
    const waiter = await acquire(root, 75, t, { className: 'native-source-test', cpuCost: 1 });
    const advance = (minutes, progress = false) => {
      for (let index = 0; index < minutes; index++) {
        now += minute;
        // A slow job can advance in bursts while still looking idle over 30 minutes.
        if (className === 'gate-entry-loads') cpuUsec += 1_000;
        if (progress && index % 5 === 0) cpuUsec += 1_000_000;
        t.mock.timers.tick(minute);
      }
    };
    advance(46, true);
    assert.equal((await requestAdmissionSample(root)).activeCount, 1);
    assert.equal((await requestAdmissionSample(root)).waitingCount, 1);
    assert.ok(!stderr.includes('HSTACK_ADMISSION_STALLED'));

    // The final burst was at minute 46; less than thirty idle minutes preserves it.
    advance(29);
    assert.equal((await requestAdmissionSample(root)).activeCount, 1);
    // Fewer than one CPU burst per sample can still produce real runner output.
    const output = once(child.stdout, 'data', { signal: t.signal });
    child.stdin.write('progress\n');
    assert.match(String((await output)[0]), /test progress/);
    await requestAdmissionSample(root);
    advance(29);
    assert.equal((await requestAdmissionSample(root)).activeCount, 1);
    advance(2);
    const closed = await once(child, 'close', { signal: t.signal });
    assert.deepEqual(closed, [124, null], 'the idle job settles and releases its worktree lease');
    assert.match(stderr, /HSTACK_ADMISSION_STALLED/);
    await waiter.admit();
    await assert.rejects(lstat(lock), { code: 'ENOENT' });
    assert.equal(await readFile(stopped, 'utf8'), await readFile(ready, 'utf8'));
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await exited;
  }
});

for (const heldPhase of ['launch', 'output credit', 'delayed stall verdict', null]) {
  test(heldPhase === 'delayed stall verdict' ? 'exact validation discards a delayed stall verdict after output resumes'
    : heldPhase ? `exact validation waits for ${heldPhase} without spending its idle window`
    : 'exact validation still settles a launched quiet payload', { ...linux, timeout: 12_000 }, async t => {
    const { buildNativeAdmissionFixtureEnv, installNativeAdmissionFixture, processCensusEnv } =
      await import('../../testkit/core/native_admission_fixture.mjs');
    let now = Date.now();
    t.mock.method(Date, 'now', () => now);
    t.mock.timers.enable({ apis: ['setInterval'] });
    const memoryKiB = 64 * 1024 * 1024;
    const inspectDisk = request => inspectWorkerDiskBudget({ ...request, commandClass: request.className,
      observeFilesystem: () => ({ device: 'exact-stall-fixture', totalBytes: 512 * 1024 ** 3,
        availableBytes: 512 * 1024 ** 3 }) });
    const { root } = await fixture(t, { readSlotCpuUsageUsec: () => 0, admitDisk: inspectDisk,
      checkDisk: inspectDisk, readMemory: () => ({ availableMemoryKiB: memoryKiB, totalMemoryKiB: memoryKiB }) });
    const home = join(root, 'worker');
    const native = await installNativeAdmissionFixture({ root: home, admissionRoot: root });
    const cwd = resolve(native.launcher, '../../../..');
    const driver = join(cwd, 'apps/stack/scripts/utils/dev_targets/exact_admission_scope.mjs');
    await copyFile(new URL('../dev_targets/exact_admission_scope.mjs', import.meta.url), driver);
    const attemptId = 'stall-fixture';
    const env = { ...processCensusEnv(root, [process.pid], buildNativeAdmissionFixtureEnv()), HOME: home,
      HAPPIER_STACK_HOME_DIR: home, HAPPIER_STACK_STORAGE_DIR: join(home, 'storage') };
    const blockedPipe = join(home, 'blocked-pipe');
    const delayStall = heldPhase === 'delayed stall verdict';
    const holdOutput = heldPhase === 'output credit' || delayStall;
    const deliveredVerdict = join(home, 'delivered-verdict');
    let deliverStall;
    if (delayStall) {
      const write = Socket.prototype.write;
      t.mock.method(Socket.prototype, 'write', function (chunk, ...args) {
        if (!deliverStall && typeof chunk === 'string' && chunk.includes('"kind":"slot-stalled"')) {
          deliverStall = () => write.call(this, chunk, ...args);
          return true;
        }
        return write.call(this, chunk, ...args);
      });
    }
    if (holdOutput) {
      const hook = join(home, 'observe-stdout.mjs');
      await writeFile(hook, `
import { renameSync, writeFileSync } from 'node:fs';
import { Socket } from 'node:net';
if (process.argv[1]?.endsWith('/admission_client.mjs') && process.argv.includes('--failure-id=${attemptId}')) {
  const output = process.stdout;
  const write = output.write.bind(output);
  let observing = false;
  output.write = function (...args) {
    const accepted = write(...args);
    if (!accepted && !observing) {
      observing = true;
      setImmediate(() => {
        if (output.writableNeedDrain) writeFileSync(${JSON.stringify(blockedPipe)}, 'blocked');
        else observing = false;
      });
    }
    return accepted;
  };
  if (${delayStall}) {
    const emit = Socket.prototype.emit;
    const stderr = process.stderr;
    const writeError = stderr.write.bind(stderr);
    let stallReported = false;
    stderr.write = function (chunk, ...args) {
      stallReported ||= String(chunk).includes('HSTACK_ADMISSION_STALLED');
      return writeError(chunk, ...args);
    };
    let observedVerdict = false;
    Socket.prototype.emit = function (event, ...args) {
      const result = emit.call(this, event, ...args);
      if (!observedVerdict && event === 'data' && String(args[0]).includes('"kind":"slot-stalled"')) {
        observedVerdict = true;
        const path = ${JSON.stringify(deliveredVerdict)};
        writeFileSync(path + '.partial', JSON.stringify({
          blocked: output.writableNeedDrain || stderr.writableNeedDrain, stallReported,
        }));
        renameSync(path + '.partial', path);
      }
      return result;
    };
  }
}
`);
      env.NODE_OPTIONS += ` --import=${pathToFileURL(hook).href}`;
    }
    const className = 'focused-validation';
    const admission = await projectExactAdmission({ repoDir: cwd, phase: 'GREEN', request: {
      command: [process.execPath, '--test', 'fixture.test.mjs'], component: '.', tests: [],
      resourceClass: className, green: 'a'.repeat(40),
    } });
    const child = spawn(process.execPath, [driver, '--scope', join(home, 'cli'), 'fixture'], {
      cwd, env, stdio: ['pipe', 'pipe', 'pipe'],
    });
    const closed = once(child, 'close');
    let diagnostics = '';
    child.stderr.setEncoding('utf8').on('data', chunk => { diagnostics += chunk; });
    child.stdin.on('error', () => {});
    const stop = () => child.stdin.end();
    t.signal.addEventListener('abort', stop, { once: true });
    const input = createInterface({ input: child.stdout });
    const frames = input[Symbol.asyncIterator]();
    const send = frame => child.stdin.write(JSON.stringify({ attemptId, ...frame }) + '\n');
    const acknowledge = stream => send({ kind: 'output-written', stream });
    const next = async match => {
      for (;;) {
        const { value, done } = await frames.next();
        assert.ok(!done, `exact scope closed before its expected frame: ${diagnostics}`);
        const frame = JSON.parse(value);
        if (match(frame)) return frame;
        if (frame.kind === 'stream') acknowledge(frame.stream);
        assert.notEqual(frame.kind, 'settled', JSON.stringify(frame));
      }
    };
    const advance = minutes => {
      for (let i = 0; i < minutes; i++) {
        now += 60_000;
        t.mock.timers.tick(60_000);
      }
    };
    const sample = () => requestAdmissionSample(root);
    const waitForMarker = async marker => {
      while (!(await lstat(marker).catch(() => null))) {
        t.signal.throwIfAborted();
        assert.equal(child.exitCode, null, diagnostics);
        await new Promise(resolve => setTimeout(resolve, 10));
      }
    };
    try {
      const { capacityWatchId } = await next(frame => frame.kind === 'baseline');
      send({ kind: 'offer', admission, arrivedAt: now, capacityWatchId });
      await next(frame => frame.kind === 'transfer');
      assert.equal((await sample()).activeCount, 1);
      if (heldPhase === 'launch') {
        advance(31);
        await sample();
        send({ kind: 'payload', launch: 'exit 23' });
        const settled = await next(frame => frame.kind === 'settled');
        assert.equal(settled.status, 23, 'the real payload runs after the transfer was held through the idle window');
        return;
      }
      send({ kind: 'payload', launch: `${holdOutput ? 'head -c 4194304 /dev/zero; ' : ''}printf 'fixture-drained\\n'; exec sleep 3600` });
      const isStdout = frame => frame.kind === 'stream' && frame.stream === 'stdout';
      if (holdOutput) {
        const first = await next(isStdout);
        assert.equal(Buffer.from(first.data, 'base64')[0], 0);
        // The credit hold reaches the real native write boundary before clock advance.
        await waitForMarker(blockedPipe);
        advance(31);
        await sample();
        if (delayStall) assert.equal(typeof deliverStall, 'function', 'the broker judged the blocked pipe idle');
        acknowledge(first.stream);
      }
      let suffix = '';
      const drained = await next(frame => {
        if (!isStdout(frame)) return false;
        const output = suffix + Buffer.from(frame.data, 'base64').toString('utf8');
        suffix = output.slice(-16);
        return suffix.includes('fixture-drained');
      });
      acknowledge(drained.stream);
      if (delayStall) {
        deliverStall();
        await waitForMarker(deliveredVerdict);
        const observed = JSON.parse(await readFile(deliveredVerdict, 'utf8'));
        assert.equal(observed.blocked, false, 'the old verdict reaches the native client after drain');
        assert.equal(observed.stallReported, false, 'the old verdict cannot cancel the now-progressing payload');
      }
      await sample();
      advance(29);
      assert.equal((await sample()).activeCount, 1);
      advance(2);
      const settled = await next(frame => frame.kind === 'settled');
      assert.equal(settled.status, 124, 'a launched quiet payload still settles after a full idle window');
    } finally {
      stop();
      await closed;
      input.close();
      t.signal.removeEventListener('abort', stop);
    }
  });
}

test('elapsed history and CPU idleness cannot cancel an admitted declaration comparison', { ...linux, timeout: 12_000 }, async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const memoryKiB = 64 * 1024 * 1024;
  const { root } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB: memoryKiB, totalMemoryKiB: memoryKiB }),
    readSlotCpuUsageUsec: () => 1_000,
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const identity = { className: 'gate-declaration-comparison', component: '.',
    entry: 'node scripts/workspaces/commitGateTypecheck.mjs', projects: ['packages/protocol'] };
  const key = JSON.stringify([identity.className, identity.component, identity.entry, identity.projects]);
  await writeFile(join(root, 'identity-durations.json'), JSON.stringify({ [key]: [2_000] }));
  const admitted = Promise.withResolvers();
  const complete = Promise.withResolvers();
  t.after(() => complete.resolve(130));
  const result = runAdmittedTask({ root, floorKiB: 60, repoDir: root, env: {}, ...identity }, (_env, signal) => {
    admitted.resolve();
    signal.addEventListener('abort', () => complete.resolve(130), { once: true });
    return complete.promise;
  }).then(status => ({ status }), error => ({ error: error.code, cause: error.stall?.cause }));
  await admitted.promise;
  now += 300_000;
  t.mock.timers.tick(DEFAULT_FILE_CHANGE_CATCH_UP_MS);
  await requestAdmissionSample(root);
  complete.resolve(0);
  assert.deepEqual(await result, { status: 0 });
});

test('a CPU-active overrun posts once when the broker watch first reports a waiter', { ...linux, timeout: 5_000 }, async t => {
  const { root, broker } = await fixture(t);
  const controller = new AbortController();
  t.after(() => controller.abort());
  const watch = watchAdmissionSamples(root, { signal: controller.signal });
  assert.equal((await watch.next()).value.activeCount, 0);
  const identity = { component: 'apps/ui', entry: 'vitest', projects: [] };
  const key = JSON.stringify(['validation', identity.component, identity.entry, identity.projects]);
  await writeFile(join(root, 'identity-durations.json'), JSON.stringify({ [key]: [50] }));
  const worker = spawn(process.execPath, ['-e', 'process.stdout.write("ready"); const end = Date.now() + 5000; while (Date.now() < end) {}'],
    { stdio: ['ignore', 'pipe', 'ignore'] });
  const workerExit = once(worker, 'exit');
  t.after(async () => { worker.kill(); await workerExit; });
  await Promise.race([once(worker.stdout, 'data'), workerExit.then(() => { throw new Error('CPU fixture exited early'); })]);
  const holder = await (await acquire(root, 90, t, { ...identity, pid: worker.pid,
    durationClass: 'targeted-validation', p99DurationMs: 1_000 })).admit();
  const samples = broker.status().sampleCount;
  let observed;
  do { observed = (await watch.next()).value; } while (!observed.overruns.length);
  assert.equal(observed.overruns.length, 1);
  assert.equal(observed.sampleCount, samples, 'crossing a duration deadline performs no process or memory sampling');
  assert.equal(observed.activeCount, 1);
  assert.equal(observed.overruns[0].p99DurationMs, 50, 'use the worker identity when it has history');
  assert.deepEqual(observed.overruns[0].requester, { component: 'apps/ui', entry: 'vitest' });
  assert.equal(observed.waitingCount, 0);

  const board = join(root, 'BOARD.md');
  const notice = join(root, 'notice.md');
  await writeFile(board, '# Fixture board\n');
  const sentinel = createLoadSentinel({ repoDir: root, graphs: [], signal: controller.signal,
    readAdmissionSamples: async () => [{ ...observed, target: 'fixture' }],
    post: async entry => {
      await writeFile(notice, entry);
      await postBoardEntry(board, notice);
    } });
  await sentinel.sampleAdmissions();
  assert.doesNotMatch(await readFile(board, 'utf8'), /admission overrun/);
  const first = await acquire(root, 100, t);
  do { observed = (await watch.next()).value; } while (observed.waitingCount !== 1);
  assert.equal(observed.overruns[0].slotId, holder.admitted.slotId);
  await sentinel.sampleAdmissions();
  const second = await acquire(root, 100, t);
  do { observed = (await watch.next()).value; } while (observed.waitingCount !== 2);
  await sentinel.sampleAdmissions();
  const posted = await readFile(board, 'utf8');
  assert.equal(posted.match(/admission overrun/g)?.length, 1);
  assert.match(posted, /launcher=vitest.*component=apps\/ui.*waiting=1/);
  assert.equal(worker.exitCode, null, 'the alert never stops the job');
  await holder.release();
  await (await first.admit()).release();
  await second.admit();
  controller.abort();
  await watch.return();
});

test('real clients waiting across a broker succession re-register with their arrival and are admitted by the successor', linux, async t => {
  // windows2-linux 2026-11-16: are queued clients stranded after a succession?
  let availableMemoryKiB = 0;
  const readMemory = () => ({ availableMemoryKiB, totalMemoryKiB: 100 });
  const { root, broker, memoryReaders } = await fixture(t, { readMemory });
  const order = [];
  const finished = Promise.withResolvers();
  t.after(() => finished.resolve());
  const waiter = name => runAdmittedTask({ root, className: 'validation', floorKiB: 60, repoDir: root, env: {} }, async () => {
    order.push(name);
    await finished.promise;
  });
  const older = waiter('older');
  while (broker.status().waitingCount !== 1) await new Promise(resolve => setImmediate(resolve));
  const younger = waiter('younger');
  while (broker.status().waitingCount !== 2) await new Promise(resolve => setImmediate(resolve));
  // Hold the startup lock across the swap, as a cutover does: a client that
  // reconnects in the gap and starts its own broker waits on this lock, then
  // finds the successor listening and exits.
  const lockFd = openSync(join(root, 'broker-start.lock'), 'a', 0o600);
  assert.equal(spawnSync('flock', ['--exclusive', '3'], { stdio: ['ignore', 'ignore', 'ignore', lockFd] }).status, 0);
  await broker.close();
  const successor = createAdmissionBroker({ root, oldLockPath: join(root, 'old-admission.lock'), ...memoryReaders, startupLockFd: lockFd });
  t.after(() => successor.close());
  await successor.start();
  while (successor.status().waitingCount !== 2) await new Promise(resolve => setTimeout(resolve, 10));
  availableMemoryKiB = 70;
  const sample = await requestAdmissionSample(root);
  assert.equal(sample.activeCount + sample.waitingCount, 2, 'both waiters are in the successor\'s table');
  while (order.length === 0) await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(order, ['older'], 'the older waiter keeps its place and is admitted first');
  finished.resolve();
  await older;
  await younger;
  assert.deepEqual(order, ['older', 'younger']);
});

test('a replayed commit retains its original arrival in each gate class', { ...linux, timeout: 6000 }, async t => {
  for (const className of ['gate-entry-loads', 'gate-package-typecheck', 'gate-declaration-comparison', 'gate-final-recheck']) {
    await t.test(className, async t => {
      const chargeKiB = HEAVYWEIGHT_COMMAND_RESOURCES[className].memoryKiB;
      const totalMemoryKiB = chargeKiB + 100;
      let availableMemoryKiB = totalMemoryKiB;
      const { root, broker } = await fixture(t, { readMemory: () => ({ availableMemoryKiB, totalMemoryKiB }) });
      const order = [];
      const arrivedAt = String(Date.now() - 1);
      const signal = AbortSignal.timeout(4000);
      const submit = (name, env = {}) => runAdmittedTask({ root, className, floorKiB: chargeKiB, repoDir: root, env, signal },
        async () => { order.push(name); return 0; });
      const packetEnv = { HAPPIER_COMMIT_GATE_ARRIVED_AT: arrivedAt };
      await submit('initial pass');
      availableMemoryKiB = 0;
      await requestAdmissionSample(root);
      const newcomer = submit('newcomer');
      while (broker.status().waitingCount !== 1 && !signal.aborted) await new Promise(resolve => setImmediate(resolve));
      const replay = submit('post-loss recheck', packetEnv);
      while (broker.status().waitingCount !== 2 && !signal.aborted) await new Promise(resolve => setImmediate(resolve));
      availableMemoryKiB = totalMemoryKiB;
      await requestAdmissionSample(root);
      await Promise.all([newcomer, replay]);
      assert.deepEqual(order, ['initial pass', 'post-loss recheck', 'newcomer']);
    });
  }
});

test('every admission of a run queues at the run\'s carried arrival', { ...linux, timeout: 6000 }, async t => {
  // nl1 2026-12-14 19:41 UTC: a placed compile run's dependency install queued at
  // position 138 as a fresh arrival, and its compile would queue again after it.
  // P03 ruling 2026-12-14: the run's one arrival holds for every class it takes.
  for (const className of ['dependency-install', 'package-dist', 'validation', 'compilation']) {
    await t.test(className, async t => {
      const chargeKiB = HEAVYWEIGHT_COMMAND_RESOURCES[className].memoryKiB;
      const totalMemoryKiB = chargeKiB + 100;
      let availableMemoryKiB = totalMemoryKiB;
      const { root, broker } = await fixture(t, { readMemory: () => ({ availableMemoryKiB, totalMemoryKiB }) });
      const order = [];
      const signal = AbortSignal.timeout(4000);
      const submit = (name, env = {}) => runAdmittedTask({ root, className, floorKiB: chargeKiB, repoDir: root, env, signal },
        async () => { order.push(name); return 0; });
      const runEnv = { HAPPIER_COMMIT_GATE_ARRIVED_AT: String(Date.now() - 1) };
      availableMemoryKiB = 0;
      await requestAdmissionSample(root);
      const newcomer = submit('newcomer');
      while (broker.status().waitingCount !== 1 && !signal.aborted) await new Promise(resolve => setImmediate(resolve));
      const preparation = submit('run preparation', runEnv);
      while (broker.status().waitingCount !== 2 && !signal.aborted) await new Promise(resolve => setImmediate(resolve));
      availableMemoryKiB = totalMemoryKiB;
      await requestAdmissionSample(root);
      await Promise.all([newcomer, preparation]);
      assert.deepEqual(order, ['run preparation', 'newcomer']);
    });
  }
});

test('an admitted command hands its run arrival to the commands it starts', linux, async t => {
  const { root } = await fixture(t);
  const before = Date.now();
  const output = join(root, 'payload-arrival');
  const status = await runAdmissionCommand({ root, className: 'validation', floorKiB: 1, machine: 'fixture',
    repoDir: root, cacheBaseDir: root, env: {}, command: process.execPath,
    args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(output)}, process.env.HAPPIER_COMMIT_GATE_ARRIVED_AT ?? '')`] });
  assert.equal(status, 0);
  const arrival = Number(await readFile(output, 'utf8'));
  assert.ok(arrival >= before && arrival <= Date.now(), `the payload names its run's arrival (${arrival})`);
});

test('an overdue head keeps its held memory across a broker succession (nl1/controller 2026-11-18)', linux, async t => {
  // The successor restarted the head's 18 GiB (nl1) and 8 GiB (controller) holds at 0 and
  // admitted work ahead of it. The waiting client re-registers with the hold it was told.
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const { root, broker, memoryReaders } = await fixture(t);
  await (await acquire(root, 60, t)).admit();
  const pledger = await (await acquire(root, 30, t)).admit();
  const stop = new AbortController();
  const head = runAdmittedTask({ root, className: 'validation', floorKiB: 50, repoDir: root, cacheBaseDir: root, env: {},
    signal: stop.signal }, async () => 0);
  // The head is still queued when the test ends: withdraw it before the brokers and root go.
  t.after(async () => { stop.abort(); await head.catch(() => {}); });
  while (broker.status().waitingCount !== 1) await new Promise(resolve => setImmediate(resolve));
  now += headReservationDelayMs;
  await pledger.release();
  // P03 ORCH 2026-12-10 14:01 UTC: a fitting waiting head holds its full floor (50) immediately.
  while ((await requestAdmissionSample(root)).head?.reservationKiB !== 50) await new Promise(resolve => setImmediate(resolve));
  // Let the held notice reach the waiting client before the broker goes away.
  await new Promise(resolve => setTimeout(resolve, 50));
  await broker.close();
  const successor = createAdmissionBroker({ root, oldLockPath: join(root, 'old-admission.lock'), ...memoryReaders,
    readCpuCapacity: () => 128 });
  t.after(() => successor.close());
  await successor.start();
  while (successor.status().waitingCount !== 1) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal((await requestAdmissionSample(root)).head.reservationKiB, 50, 'the successor keeps the head\'s hold');
  const small = await acquire(root, 20, t, { noWait: true });
  assert.equal((await small.next()).reason, 'HSTACK_MEMORY_BUSY', 'nothing is admitted ahead of the head with its hold');
});

test('current admission clients retain duration metadata across broker succession', linux, async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const { root, broker, memoryReaders } = await fixture(t);
  const started = Promise.withResolvers();
  const finished = Promise.withResolvers();
  const task = runAdmittedTask({ root, className: 'validation', floorKiB: 1, repoDir: root,
    env: { HAPPIER_ADMISSION_DURATION_CLASS: 'targeted-validation', HAPPIER_ADMISSION_DURATION_P99_MS: '100' } }, async () => {
    started.resolve();
    return await finished.promise;
  });
  t.after(() => finished.resolve());
  await started.promise;
  const slotId = broker.status().nextOverrunAt;
  await broker.close();
  const replacement = createAdmissionBroker({ root, oldLockPath: join(root, 'old-admission.lock'), ...memoryReaders });
  t.after(() => replacement.close());
  await replacement.start();
  now += 401;
  // A sample is an ordered control boundary after the retained client socket
  // advertises the metadata to the replacement broker.
  await new Promise(resolve => setImmediate(resolve));
  const sample = await requestAdmissionSample(root);
  assert.equal(sample.overruns.length, 1);
  assert.equal(sample.overruns[0].ageMs, 401);
  assert.equal(sample.overruns[0].p99DurationMs, 100);
  assert.ok(slotId > 0);
  finished.resolve();
  await task;
});

test('a nested compilation inherits the live parent grant while unrelated work queues', { ...linux, timeout: 10_000 }, async t => {
  const { root, broker, memoryReaders } = await fixture(t);
  const holder = await (await acquire(root, 100, t, { className: 'compilation-ui' })).admit();
  const unrelated = await acquire(root, 100, t);
  assert.equal((await requestAdmissionSample(root)).waitingCount, 1);
  const clientPath = fileURLToPath(new URL('./admission_client.mjs', import.meta.url));
  const runChild = async currentBroker => {
    const child = spawn(process.execPath, [clientPath, '--run', `--root=${root}`, '--class=compilation', '--floor-kib=100',
      '--machine=fixture', `--repo=${root}`, '--failure-id=nested', '--', process.execPath, '-p',
      'JSON.stringify([process.env.HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT, process.env.GOMAXPROCS])'],
    { env: {}, signal: t.signal, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '', diagnostics = '';
    child.stdout.setEncoding('utf8').on('data', value => { output += value; });
    child.stderr.setEncoding('utf8').on('data', value => { diagnostics += value; });
    assert.deepEqual(await once(child, 'close'), [0, null], diagnostics);
    assert.deepEqual(JSON.parse(output), [String(process.pid), String(holder.admitted.workers)]);
    assert.doesNotMatch(diagnostics, /waiting for admission/);
    assert.equal(currentBroker.status().activeCount, 1);
  };
  await runChild(broker);
  assert.equal((await requestAdmissionSample(root)).waitingCount, 1);
  unrelated.socket.destroy();
  await broker.close();
  const successor = createAdmissionBroker({ root, oldLockPath: join(root, 'old-admission.lock'), ...memoryReaders });
  t.after(() => successor.close());
  await successor.start();
  await runChild(successor);
  assert.equal(successor.status().waitingCount, 0);
});

test('an admitted command reports its run time, excluding its queue wait, once for its dispatcher', linux, async t => {
  const { root } = await fixture(t);
  const holder = await (await acquire(root, 100, t)).admit();
  const lines = [];
  t.mock.method(console, 'error', line => { lines.push(String(line)); });
  const completion = runAdmissionCommand({ root, className: 'native-source-test', floorKiB: 1, failureId: 'dispatch-7',
    machine: 'fixture', repoDir: root, cacheBaseDir: root, env: {}, command: process.execPath,
    args: ['-e', 'setTimeout(() => {}, 50)'] });
  // The dispatcher's wall clock includes this queue wait; run time must not.
  await new Promise(resolve => setTimeout(resolve, 400));
  await holder.release();
  assert.equal(await completion, 0);
  t.mock.restoreAll();
  const markers = lines.filter(line => line.startsWith('HSTACK_ADMISSION_RUN_MS:'));
  assert.equal(markers.length, 1, lines.join('\n'));
  const [, id, ms] = markers[0].split(':');
  assert.equal(id, 'dispatch-7');
  assert.ok(Number(ms) >= 50 && Number(ms) < 400, `run time ${ms} ms must exclude the 400 ms queue wait`);
});

test('CPU admission grants reach the real payload worker controls', linux, async t => {
  const { root } = await fixture(t, { cpuCores: 2 });
  const resultPath = join(root, 'worker-controls.json');
  for (const [index, env] of [{}, { GOMAXPROCS: '', HAPPIER_VITEST_GOVERNOR_MAX_WORKERS: '' }].entries()) {
    const status = await runAdmissionCommand({ root, className: 'native-source-test', floorKiB: 1,
      // KiB-unit fixture: the runner's real cgroup peak must not size the repeat.
      readJobPeakKiB: () => null,
      machine: 'fixture', repoDir: root, cacheBaseDir: root, env, command: process.execPath,
      component: '.', entry: `node worker-budget-fixture-${index}.mjs`, args: ['--input-type=module', '-e',
        'import{writeFileSync}from"node:fs";writeFileSync(process.argv[1],JSON.stringify({go:process.env.GOMAXPROCS,vitest:process.env.HAPPIER_VITEST_GOVERNOR_MAX_WORKERS}))',
        resultPath] });
    assert.equal(status, 0);
    assert.deepEqual(JSON.parse(await readFile(resultPath, 'utf8')), { go: '1', vitest: '1' });
  }
});

test('fixed CPU capacity queues work without observing memory until a holder releases', linux, async t => {
  const clock = captureRecoveryClock(t);
  let reads = 0;
  const { root, broker } = await fixture(t, { cpuCores: 2, readMemory: () => {
    reads += 1;
    return { availableMemoryKiB: 100, totalMemoryKiB: 100 };
  } });
  const first = await acquire(root, 1, t);
  const held = await first.admit();
  const second = await acquire(root, 1, t);
  await second.admit();
  const third = await acquire(root, 1, t);
  const barrier = await request(root, { kind: 'sample' });
  await barrier.next(); barrier.socket.destroy();
  assert.equal(broker.status().activeCount, 2);
  assert.equal(broker.status().reservedCpuCores, 2);
  assert.equal(broker.status().unreservedCpuCores, 0);
  assert.equal(broker.status().queuedCpuCores, 1);
  const before = reads;
  await clock.tick();
  const after = await request(root, { kind: 'sample' });
  await after.next(); after.socket.destroy();
  assert.equal(reads, before, 'CPU-only waiters must not trigger memory/process walks');
  await held.release();
  await third.admit();
  assert.equal(broker.status().reservedCpuCores, 2);
});

test('CPU capacity refusal is observable and dynamic export workers fit both resources', linux, async t => {
  const gib = 1024 * 1024;
  const exportFloor = 9 * gib;
  const { root, broker } = await fixture(t, { cpuCores: 2,
    readMemory: () => ({ availableMemoryKiB: exportFloor, totalMemoryKiB: exportFloor }) });
  const oversized = await acquire(root, 1, t, { cpuCost: 3, className: 'compilation' });
  assert.equal((await oversized.next()).reason, 'HSTACK_CPU_CAPACITY');
  const client = await acquire(root, 32 * gib, t, { className: 'source-web-export' });
  const held = await client.admit();
  assert.equal(held.admitted.workers, 2);
  assert.equal(held.admitted.cpuCores, 2);
  assert.equal(broker.status().reservedMemoryKiB, exportFloor);
  assert.equal(broker.status().reservedCpuCores, 2);
});

test('broker succession recovers CPU reservations from live slot sockets', linux, async t => {
  const { root, broker, memoryReaders } = await fixture(t, { cpuCores: 2 });
  const first = await acquire(root, 1, t, { cpuCost: 2 });
  const held = await first.admit();
  await broker.close();
  let capacityReads = 0;
  const replacement = createAdmissionBroker({ root, oldLockPath: join(root, 'old-admission.lock'), ...memoryReaders,
    readCpuCapacity: () => { capacityReads += 1; return 2; } });
  await replacement.start();
  t.after(() => replacement.close());
  assert.equal(replacement.status().reservedCpuCores, 2);
  const queued = await acquire(root, 1, t);
  const barrier = await request(root, { kind: 'sample' });
  await barrier.next(); barrier.socket.destroy();
  assert.equal(replacement.status().activeCount, 1);
  assert.equal(replacement.status().waitingCount, 1);
  assert.equal(capacityReads, 1, 'fixed host capacity is read once, never on arrival');
  await held.release();
  await queued.admit();
  assert.equal(replacement.status().reservedCpuCores, 1);
});

test('tsrs compilation retains its memory floor and charges its observed CPU class', linux, async t => {
  const { HEAVYWEIGHT_COMMAND_RESOURCES } = await import('../dev_targets/command_resources.mjs');
  const floorKiB = HEAVYWEIGHT_COMMAND_RESOURCES['compilation-ui-tsrs']?.memoryKiB;
  assert.equal(floorKiB, 12 * 1024 * 1024);
  let capacityKiB = 2 * floorKiB - 1;
  const { root, broker } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB: capacityKiB, totalMemoryKiB: 64 * 1024 * 1024 }),
  });
  const first = await acquire(root, floorKiB, t, { className: 'compilation-ui-tsrs' });
  const held = await first.admit();
  const second = await acquire(root, floorKiB, t, { className: 'compilation-ui-tsrs' });
  const sample = await request(root, { kind: 'sample' });
  await sample.next();
  sample.socket.destroy();
  assert.equal(broker.status().activeCount, 1);
  assert.equal(broker.status().waitingCount, 1);
  capacityKiB += 1;
  const exact = await request(root, { kind: 'sample' });
  await exact.next();
  exact.socket.destroy();
  assert.equal(broker.status().activeCount, 1);
  assert.equal(broker.status().reservedCpuCores, 17);
  await held.release();
  await second.admit();
  assert.equal(broker.status().activeCount, 1);
  assert.equal(broker.status().waitingCount, 0);
  assert.equal(broker.status().reservedMemoryKiB, floorKiB);
});

test('compilation grants reach parallel and explicit single-threaded payloads', linux, async t => {
  const { root } = await fixture(t, { cpuCores: 48 });
  const resultPath = join(root, 'compiler-core-grant');
  for (const [project, compilerArgs, cores] of [
    ['parallel', [], '6'], ['serial', ['--singleThreaded'], '2'], ['explicit-parallel', ['--singleThreaded', 'false'], '6'],
  ]) {
    const status = await runAdmissionCommand({ root, className: 'compilation', floorKiB: 1,
      readJobPeakKiB: () => null, machine: 'fixture', repoDir: root, cacheBaseDir: root, env: {},
      authoredArgs: ['node', 'scripts/workspaces/runTypeScriptCli.mjs', ...compilerArgs], projects: [project],
      command: process.execPath, args: ['-e',
        'require("node:fs").writeFileSync(process.argv[1], process.env.GOMAXPROCS)', resultPath] });
    assert.equal(status, 0);
    assert.equal(await readFile(resultPath, 'utf8'), cores);
  }
});

test('a cold worker compiler books its class value, without headroom or a cap on its dedicated scope', linux, async t => {
  const gib = 1024 * 1024;
  let hostAvailable = 100 * gib;
  const { root } = await fixture(t, { readMemory: () => ({
    availableMemoryKiB: hostAvailable, totalMemoryKiB: 100 * gib, hostAvailableMemoryKiB: hostAvailable,
  }) });
  const unit = 'happier-jobs-123-fixture.scope';
  const scope = `/user.slice/user-${process.getuid()}.slice/user@${process.getuid()}.service/happier.slice/happier-jobs.slice/${unit}`;
  const limitFile = join(root, 'limit');
  await writeFile(limitFile, 'max');
  await writeFile(join(root, 'systemctl'), `#!/bin/sh
[ "$1 $2 $3 $4" = '--user set-property --runtime ${unit}' ] || exit 99
printf '%s' "\${5#MemoryMax=}" > "${limitFile}"
`, { mode: 0o755 });

  let ownScope = '/uncapped.scope';
  let oom = 0;
  const read = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (path, ...args) => {
    if (path === '/proc/self/cgroup') return `0::${ownScope}\n`;
    if (path === '/proc/meminfo') return `MemAvailable: ${hostAvailable} kB\n`;
    if (path === `/sys/fs/cgroup${scope}/memory.max`) return read(limitFile, 'utf8');
    if (path === `/sys/fs/cgroup${scope}/memory.events.local`) return `oom ${oom}\n`;
    return read(path, ...args);
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const options = { root, className: 'compilation-cli', floorKiB: 15 * gib,
    machine: 'fixture', repoDir: root, cacheBaseDir: root, readJobPeakKiB: () => null,
    env: { HAPPIER_DEV_TARGET_EXECUTION: '1', HAPPIER_ADMISSION_AUTO_HOST_MEMORY_FLOOR_KIB: String(30 * gib),
      NODE_OPTIONS: '--enable-source-maps --max_old_space_size=65536',
      PATH: `${root}:/usr/bin:/bin` } };
  const mustNotLaunch = () => assert.fail('compiler ran without a dedicated scope or available memory');
  await assert.rejects(runAdmittedTask(options, mustNotLaunch), { code: 'HSTACK_COMPILER_MEMORY_LIMIT' });
  ownScope = scope;
  hostAvailable = admissionMemory.HOST_MEMORY_EMERGENCY_KIB + 15 * gib - 1;
  await assert.rejects(runAdmittedTask({ ...options, noWait: true }, mustNotLaunch), { code: 'HSTACK_MEMORY_BUSY' });
  hostAvailable = 49 * gib;
  assert.equal(await runAdmittedTask(options, async env => {
    assert.equal(await readFile(limitFile, 'utf8'), 'max');
    assert.equal(env.NODE_OPTIONS, options.env.NODE_OPTIONS);
    return 0;
  }), 0);
  // Retained launchers can send the previous 16 GiB Home floor. U11
  // hit the resulting 19.5 GiB scope limit before returning a verdict.
  await writeFile(limitFile, 'max');
  const home = { ...options, className: 'compilation-server', floorKiB: 16 * gib, noWait: true };
  hostAvailable = admissionMemory.HOST_MEMORY_EMERGENCY_KIB + 20 * gib - 1;
  await assert.rejects(runAdmittedTask(home, mustNotLaunch), { code: 'HSTACK_MEMORY_BUSY' });
  hostAvailable += 1;
  assert.equal(await runAdmittedTask(home, async () => {
    assert.equal(await readFile(limitFile, 'utf8'), 'max');
    assert.equal((await requestAdmissionSample(root)).reservedMemoryKiB, 20 * gib);
    return 0;
  }), 0);
  await writeFile(limitFile, String(10 * gib * 1024));
  hostAvailable = 41 * gib;
  assert.equal(await runAdmittedTask(options, async env => {
    assert.equal(Number(await readFile(limitFile, 'utf8')), 10 * gib * 1024);
    assert.match(env.NODE_OPTIONS, / --max-old-space-size=7680$/u);
    return 0;
  }), 0);
  assert.equal(await runAdmittedTask(options, () => {
    oom += 1;
    return 0;
  }), 137, 'a cgroup OOM cannot publish a successful result');
});

test('an uncapped worker job keeps the default Node heap', linux, async t => {
  const gib = 1024 * 1024;
  const { root } = await fixture(t, { readMemory: () => ({
    availableMemoryKiB: 100 * gib, totalMemoryKiB: 100 * gib, hostAvailableMemoryKiB: 100 * gib,
  }) });
  const scope = `/user.slice/user-${process.getuid()}.slice/user@${process.getuid()}.service/happier.slice/happier-jobs.slice/happier-jobs-123-fixture.scope`;
  const read = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (path, ...args) => {
    if (path === '/proc/self/cgroup') return `0::${scope}\n`;
    if (path === `/sys/fs/cgroup${scope}/memory.max`) return 'max\n';
    return read(path, ...args);
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  // A class envelope is an admission reservation, not a ceiling: a focused
  // Vitest worker needs more than 75% of its 1 GiB estimate.
  assert.equal(await runAdmittedTask({ root, className: 'focused-validation', floorKiB: gib,
    machine: 'fixture', repoDir: root, cacheBaseDir: root, readJobPeakKiB: () => null,
    env: { HAPPIER_DEV_TARGET_EXECUTION: '1', NODE_OPTIONS: '--enable-source-maps' } }, async env => {
    assert.equal(env.NODE_OPTIONS, '--enable-source-maps');
    return 0;
  }), 0);
});

test('nineteen cold multithreaded compiles cannot all reserve a 48-core host', { ...linux, timeout: 6000 }, async t => {
  const { root } = await fixture(t, { cpuCores: 48, readCpuPressure: () => 0,
    readSlotWorkingSetKiB: () => 1 });
  for (let index = 0; index < 19; index++) {
    await acquire(root, 4, t, { className: 'compilation', p99DurationMs: 60_000, durationClass: 'compilation' });
  }
  const offered = await requestAdmissionSample(root);
  assert.equal(offered.activeCount, 8, `the CPU budget must hold the burst to eight offers, got ${offered.activeCount} of 19`);
  assert.equal(offered.waitingCount, 11);
  assert.equal(offered.reservedMemoryKiB, 32, 'fresh offers reserve their full working-set floors');
  assert.equal(offered.reservedCpuCores, 48);
});

test('memory-fitting CPU-heavy waiters admit up to cores minus runnable pressure', { ...linux, timeout: 6000 }, async t => {
  const clock = captureRecoveryClock(t);
  let pressure = 3;
  const { root, broker } = await fixture(t, { cpuCores: 12, readCpuPressure: () => pressure });
  const waiters = [];
  for (let index = 0; index < 9; index++) {
    waiters.push(await acquire(root, 1, t, { className: 'compilation', cpuCost: 4 }));
  }
  const snapshot = await requestAdmissionSample(root);
  assert.equal(snapshot.activeCount, 2);
  assert.equal(snapshot.waitingCount, 7);
  assert.equal(snapshot.reservedCpuCores, 8);
  assert.equal(snapshot.cpuPressureCores, 3);
  assert.equal(snapshot.unreservedCpuCores, 1);
  for (const waiter of waiters.slice(0, 2)) {
    assert.equal((await waiter.admit()).admitted.cpuCores, 4);
  }
  const check = await request(root, { kind: 'check', floorKiB: 1, className: 'compilation', cpuCost: 4 });
  assert.equal((await check.next()).reason, 'HSTACK_CPU_BUSY');
  check.socket.destroy();
  pressure = 0;
  const afterPressureDrop = await request(root, { kind: 'check', floorKiB: 1, className: 'compilation', cpuCost: 4 });
  assert.equal((await afterPressureDrop.next()).kind, 'admitted');
  afterPressureDrop.socket.destroy();
  await clock.tick();
  await waiters[2].admit();
  assert.equal(broker.status().reservedCpuCores, 12);
});

test('load relief alone wakes a parked UI offer without any slot release', { ...linux, timeout: 6000 }, async t => {
  const clock = captureRecoveryClock(t);
  let hostLoad = 13;
  const { root } = await fixture(t, {
    cpuCores: 12, readCpuPressure: () => 0, readHostLoad: () => hostLoad,
    readMemory: () => ({ availableMemoryKiB: 100 * 1024 * 1024, totalMemoryKiB: 100 * 1024 * 1024 }),
  });
  const watch = await request(root, { kind: 'watch', capacity: true });
  t.after(() => watch.socket.destroy());
  const { capacityWatchId } = await watch.next();
  const ui = { resourceClass: 'focused-validation-ui', component: 'apps/ui', entry: 'pnpm exec vitest' };
  const declined = await acquire(root, 1, t, { ...ui, noWait: true, capacityWatchId });
  const refusal = await declined.next();
  assert.equal(refusal.reason, 'HSTACK_CPU_BUSY');
  assert.equal(refusal.capacityWatchArmed, true);
  hostLoad = 12;
  await clock.tick();
  const edge = await watch.next();
  assert.equal(edge.capacityChanged, true);
  assert.equal(edge.capacityReason, refusal.capacityReason);
  await (await acquire(root, 1, t, ui)).admit();
});

test('host load defers UI Vitest without blocking other validation', { ...linux, timeout: 6000 }, async t => {
  let hostLoad = 13;
  const { root } = await fixture(t, {
    cpuCores: 12, readCpuPressure: () => 0, readHostLoad: () => hostLoad,
    readMemory: () => ({ availableMemoryKiB: 100 * 1024 * 1024, totalMemoryKiB: 100 * 1024 * 1024 }),
  });
  const ui = { resourceClass: 'focused-validation-ui', component: 'apps/ui', entry: 'pnpm exec vitest' };
  const declined = await acquire(root, 1, t, { ...ui, noWait: true });
  assert.equal((await declined.next()).reason, 'HSTACK_CPU_BUSY');
  const queued = await acquire(root, 1, t, ui);
  const other = await acquire(root, 1, t, { resourceClass: 'focused-validation', component: 'apps/cli', entry: 'pnpm exec vitest' });
  const grant = await other.admit();
  hostLoad = 12;
  await grant.release();
  await queued.admit();
});

test('an idle host starts only its memory-fitting head under outside CPU pressure', { ...linux, timeout: 6000 }, async t => {
  const clock = captureRecoveryClock(t);
  let availableMemoryKiB = 20;
  const { root } = await fixture(t, {
    cpuCores: 8,
    readCpuPressure: () => 12,
    readMemory: () => ({ availableMemoryKiB, totalMemoryKiB: 100 }),
  });
  const head = await acquire(root, 40, t, { className: 'compilation', cpuCost: 4 });
  const second = await acquire(root, 10, t, { className: 'compilation', cpuCost: 4 });
  const memoryBlocked = await requestAdmissionSample(root);
  assert.equal(memoryBlocked.activeCount, 0, 'the smaller second request must not get the idle exception');
  assert.equal(memoryBlocked.waitingCount, 2);

  availableMemoryKiB = 100;
  await clock.tick();
  const offered = await requestAdmissionSample(root);
  assert.equal(offered.activeCount, 1, 'outside pressure must not block the sole memory-fitting head');
  assert.equal(offered.waitingCount, 1, 'the first offer consumes the exception before the client sends ready');
  assert.equal(offered.reservedCpuCores, 4);
  assert.equal(offered.cpuPressureCores, 12);
  assert.equal(offered.unreservedCpuCores, 0);

  const held = await head.admit();
  assert.equal((await requestAdmissionSample(root)).waitingCount, 1);
  await held.release();
  const next = await second.admit();
  assert.equal(next.admitted.cpuCores, 4);
  assert.equal((await requestAdmissionSample(root)).waitingCount, 0);
});

test('a protected compilation can use its CPU-pressure exception behind an unachievable slice floor', linux, async t => {
  const gib = 1024 * 1024;
  let availableMemoryKiB = 13 * gib;
  const { root } = await fixture(t, {
    cpuCores: 12,
    readCpuPressure: () => 2,
    readMemory: () => ({ availableMemoryKiB, totalMemoryKiB: 18 * gib,
      hostAvailableMemoryKiB: emergencyKiB + availableMemoryKiB, hostTotalMemoryKiB: 26 * gib }),
  });
  const entry = 'node windows2-cpu-head.mjs';
  const cpuKey = JSON.stringify(['cpu-millicores/compilation', '.', entry, []]);
  await writeFile(join(root, 'identity-kernel-peaks.json'), JSON.stringify({ [cpuKey]: [8000] }));

  const oldest = await acquire(root, 14 * gib, t, {
    className: 'focused-validation', arrivedAt: Date.now() - 2 * headReservationDelayMs,
  });
  assert.equal((await requestAdmissionSample(root)).activeCount, 0, 'the older floor cannot fit the current jobs slice');

  const compiler = await acquire(root, 7 * gib, t, {
    className: 'compilation', component: '.', entry, arrivedAt: Date.now() - headReservationDelayMs,
  });
  const offered = await requestAdmissionSample(root);
  assert.equal(offered.activeCount, 1, 'the protected compiler can use the otherwise idle cores');
  assert.equal(offered.reservedCpuCores, 12, 'the offer retains the learned CPU charge');
  assert.equal(offered.waitingCount, 1, 'the older request stays queued');

  const admittedCompiler = await compiler.admit();
  const refill = await acquire(root, gib, t, { noWait: true, cpuCost: 1 });
  assert.equal((await refill.next()).reason, 'HSTACK_CPU_BUSY');

  availableMemoryKiB = 15 * gib;
  await admittedCompiler.release();
  const resumed = await oldest.admit();
  assert.equal(resumed.admitted.cpuCores, 1);
  await resumed.release();
});

test('an aged head can use the sole CPU-pressure exception on a busy host across succession', { ...linux, timeout: 6000 }, async t => {
  const clock = captureRecoveryClock(t);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  let pressure = 0;
  let availableMemoryKiB = 100;
  const readCpuPressure = () => pressure;
  const { root, broker, memoryReaders } = await fixture(t, {
    cpuCores: 8, readCpuPressure,
    readMemory: () => ({ availableMemoryKiB, totalMemoryKiB: 100 }),
  });
  const acquireDist = (floorKiB, requestedCpuCores, arrivedAt = now) =>
    acquire(root, floorKiB, t, { className: 'package-dist', cpuCost: requestedCpuCores, arrivedAt });
  await (await acquireDist(20, 2)).admit();
  const releasing = await (await acquireDist(10, 3)).admit();
  pressure = 12;
  const arrivedAt = now;
  const head = await acquire(root, 40, t, { className: 'compilation', cpuCost: 4, arrivedAt });
  await acquireDist(10, 1);
  now += headReservationDelayMs - 1;
  await clock.tick();
  assert.equal((await requestAdmissionSample(root)).activeCount, 2, 'fresh head remains subject to outside pressure');

  // Memory changed since the last sample: age alone cannot grant the head.
  availableMemoryKiB = 65;
  now += 1;
  await clock.tick();
  const memoryBlocked = await requestAdmissionSample(root);
  assert.equal(memoryBlocked.activeCount, 2, 'the aged head must still fit current memory');
  assert.equal(memoryBlocked.waitingCount, 2, 'the smaller second waiter cannot take its place');

  availableMemoryKiB = 100;
  pressure = 2;
  await clock.tick();
  const blockedByReservations = await requestAdmissionSample(root);
  assert.equal(blockedByReservations.activeCount, 2, 'a smaller job must not backfill while the aged head fits memory');
  assert.equal(blockedByReservations.waitingCount, 2);

  const focused = await acquire(root, 1, t, { className: 'focused-validation', noWait: true });
  assert.equal((await focused.next()).reason, 'HSTACK_CPU_BUSY');
  const heldForHead = await requestAdmissionSample(root);
  assert.equal(heldForHead.activeCount, 2, 'focused work cannot pass the overdue head');
  assert.equal(heldForHead.reservedCpuCores, 5);

  pressure = 12;
  await releasing.release();
  const offered = await requestAdmissionSample(root);
  assert.equal(offered.activeCount, 2, 'the aged head must start alongside the original slot under excess outside pressure');
  assert.equal(offered.reservedCpuCores, 6);
  assert.equal(offered.waitingCount, 1, 'the pending offer already consumes the exception');
  const held = await head.admit();

  await broker.close();
  const successor = createAdmissionBroker({ root, oldLockPath: join(root, 'old-admission.lock'),
    ...memoryReaders, readCpuCapacity: () => 8, readCpuPressure });
  t.after(() => successor.close());
  await successor.start();
  const second = await acquireDist(10, 1, arrivedAt);
  const retained = await requestAdmissionSample(root);
  assert.equal(retained.activeCount, 2, 'a successor must not offer a second exception');
  assert.equal(retained.waitingCount, 1);
  await held.release();
  await second.admit();
  const next = await requestAdmissionSample(root);
  assert.equal(next.activeCount, 2, 'the aged waiter can borrow the exception after release');
  assert.equal(next.waitingCount, 0);
});

// Job scopes report cumulative cpu.stat usage. Each test advances the clock by
// whole CPU windows so the broker reads busy cores, never runnable threads.
function scopeCpuFixture(t, pids) {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const uid = process.getuid();
  const proc = new Map([['/proc/self/cgroup', '0::/\n']]);
  const usage = new Map();
  const rates = new Map();
  const scopes = new Map();
  for (const pid of pids) {
    const scope = `/user.slice/user-${uid}.slice/user@${uid}.service/happier.slice/happier-jobs.slice/happier-jobs-${pid}-fixture.scope`;
    scopes.set(pid, scope);
    proc.set(`/proc/${pid}/cgroup`, `0::${scope}\n`);
    usage.set(pid, 0);
  }
  const read = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (path, ...args) => {
    for (const [pid, scope] of scopes) {
      if (path === `/sys/fs/cgroup${scope}/cpu.stat`) {
        if (!usage.has(pid)) throw Object.assign(new Error('gone'), { code: 'ENOENT' });
        return `usage_usec ${usage.get(pid)}\n`;
      }
    }
    return proc.get(path) ?? read(path, ...args);
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  return {
    get now() { return now; },
    setBusy: (pid, cores) => rates.set(pid, cores),
    remove: pid => usage.delete(pid),
    advance: ms => {
      now += ms;
      for (const [pid, cores] of rates) if (usage.has(pid)) usage.set(pid, usage.get(pid) + cores * ms * 1000);
    },
  };
}

const cpuWindowMs = DEFAULT_FILE_CHANGE_CATCH_UP_MS;

async function checkCpu(root, extra = { className: 'compilation', cpuCost: 1 }) {
  const probe = await request(root, { kind: 'check', floorKiB: 1, ...extra });
  const result = await probe.next();
  probe.socket.destroy();
  return result;
}

test('admitted scope CPU use leaves remaining cores available', linux, async t => {
  const cpu = scopeCpuFixture(t, [process.pid]);
  let hostBusy = 0;
  const { root } = await fixture(t, { cpuCores: 12, readCpuPressure: () => hostBusy });
  await (await acquire(root, 1, t, { className: 'compilation', cpuCost: 4 })).admit();
  await (await acquire(root, 1, t, { cpuCost: 2 })).admit();
  cpu.advance(cpuWindowMs);
  await checkCpu(root);
  cpu.setBusy(process.pid, 6);
  hostBusy = 6;
  cpu.advance(cpuWindowMs);
  const next = await acquire(root, 1, t, { className: 'compilation', cpuCost: 6 });
  const snapshot = await requestAdmissionSample(root);
  assert.equal(snapshot.activeCount, 3, 'the holder’s own busy cores must not block the remaining six cores');
  assert.equal(snapshot.cpuPressureCores, 0);
  const held = await next.admit();
  await held.release();

  hostBusy = 8;
  cpu.advance(cpuWindowMs);
  const outcome = await checkCpu(root, { className: 'compilation', cpuCost: 6 });
  assert.equal(outcome.cpuPressureCores, 2, 'shared scope members count only once and outside use remains charged');
  assert.equal(outcome.reason, 'HSTACK_CPU_BUSY');
});

test('host CPU is busy cores over a complete window, not the instant run queue', linux, async t => {
  // nl3 2026-12-14: 69-236 runnable threads within 10 s while 46% of 128 cores idled.
  let now = 1_000_000;
  let stat = { busy: 0, idle: 0 };
  const read = path => {
    if (path === '/proc/loadavg') return '345.76 236.22 138.72 236/30564 1471175\n';
    if (path === '/proc/stat') return `cpu  ${stat.busy} 0 0 ${stat.idle} 0 0 0 0 0 0\ncpu0 0 0 0 0 0 0 0 0 0 0\n`;
    throw new Error(`unexpected ${path}`);
  };
  const observe = admissionMemory.createHostCpuObserver({ cores: 128, windowMs: 1000, read, now: () => now });
  assert.equal(observe(), undefined, 'nothing is known before a window completes');
  now += 1000;
  stat = { busy: 55 * 100, idle: 73 * 100 };
  assert.equal(observe(), 55);
  now += 400;
  stat = { busy: stat.busy + 128 * 40, idle: stat.idle };
  assert.equal(observe(), 55, 'a reading inside the window reuses the last complete window');
  now += 600;
  stat = { busy: stat.busy + 128 * 60, idle: stat.idle };
  assert.equal(observe(), 128);
});

for (const learned of [true, false]) test(`a queued source bundle starts on quiet ${learned ? 'learned' : 'cold'} validation scopes`, { ...linux, timeout: 6000 }, async t => {
  const clock = captureRecoveryClock(t);
  const pids = [900001, 900002, 900003, 900004];
  const cpu = scopeCpuFixture(t, pids);
  let hostBusy = 0;
  const { root } = await fixture(t, { cpuCores: 12, readCpuPressure: () => hostBusy });
  const className = 'validation';
  const entry = 'node validation-cpu-fixture.mjs';
  const key = JSON.stringify(['cpu-millicores/validation', '.', entry, []]);
  if (learned) await writeFile(join(root, 'identity-kernel-peaks.json'), JSON.stringify({ [key]: [1500] }));
  for (const pid of pids) {
    const active = await (await acquire(root, 10, t, { className, component: '.', entry, pid })).start();
    assert.equal(active.admitted.workers, 3);
    cpu.setBusy(pid, 3);
  }
  cpu.advance(cpuWindowMs);
  await checkCpu(root);
  hostBusy = 12;
  cpu.advance(cpuWindowMs);
  const bundle = await acquire(root, 25, t, { className: 'source-bundle',
    entry: 'node apps/stack/scripts/build/build_source_runtime.mjs' });
  const full = await requestAdmissionSample(root);
  assert.equal(full.activeCount, 4);
  assert.equal(full.waitingCount, 1);
  assert.equal(full.reservedCpuCores, 12);
  assert.ok(full.availableMemoryKiB - full.reservedMemoryKiB >= 25);
  assert.equal(clock.active.size, 1, 'the CPU waiter uses the existing capacity catch-up');

  for (const pid of pids) cpu.setBusy(pid, 1);
  cpu.remove(pids[0]);
  hostBusy = 4;
  cpu.advance(cpuWindowMs);
  const checkCapacity = () => checkCpu(root, { className: 'source-bundle' });
  const ready = await checkCapacity();
  assert.equal(ready.reservedCpuCores, 6, 'each measured scope charges one busy core and the missing scope keeps three');
  assert.equal(ready.kind, 'admitted');
  await clock.tick();
  const started = await bundle.admit();
  assert.equal(started.admitted.workers, 2);
  const quieter = await requestAdmissionSample(root);
  assert.equal(quieter.activeCount, 5, 'no incumbent finished');
  assert.equal(quieter.waitingCount, 0);
  assert.equal(quieter.reservedCpuCores, 3 + 3 + 2,
    'only the missing scope and pending launch retain their grants');
  assert.equal(quieter.cpuPressureCores, 1, 'unattributable work stays charged as host use');
  assert.equal(clock.active.size, 0, 'admission withdraws the catch-up when no waiter remains');

  if (learned) {
    cpu.setBusy(pids[1], 4);
    hostBusy += 3;
    cpu.advance(cpuWindowMs);
    const busy = await checkCapacity();
    assert.equal(busy.reason, 'HSTACK_CPU_BUSY');
    assert.equal(busy.reservedCpuCores, 11, 'a burst of busy cores must be counted even above the original grant');
  }
});

test('overrun compilation grants make room for a fifth compile when their scopes are quiet', { ...linux, timeout: 6000 }, async t => {
  const pids = [900001, 900002, 900003, 900004];
  const cpu = scopeCpuFixture(t, pids);
  let hostBusy = 0;
  const { root } = await fixture(t, { cpuCores: 48, readCpuPressure: () => hostBusy });
  const classes = ['compilation-ui-tsrs', 'compilation-ui-tsrs', 'compilation-ui', 'compilation'];
  for (const [index, className] of classes.entries()) {
    await (await acquire(root, 10, t, { className, pid: pids[index],
      p99DurationMs: 1000, durationClass: 'compilation' })).start();
  }
  const fifth = await acquire(root, 10, t, { className: 'compilation' });
  const before = await requestAdmissionSample(root);
  assert.equal(before.reservedCpuCores, 46);
  assert.equal(before.waitingCount, 1);

  cpu.advance(1001);
  await checkCpu(root);
  cpu.advance(cpuWindowMs);
  // An ordinary queue event samples current CPU and wakes the retained request.
  const trigger = await acquire(root, 10, t, { className: 'compilation' });
  const after = await requestAdmissionSample(root);
  assert.equal(after.waitingCount, 0, 'both waiters must fit once the incumbent scopes are quiet');
  assert.equal((await fifth.admit()).admitted.cpuCores, 6);
  await trigger.admit();
  assert.equal((await requestAdmissionSample(root)).reservedCpuCores, 12);

  cpu.setBusy(pids[0], 32);
  hostBusy = 32;
  cpu.advance(cpuWindowMs);
  const busy = await checkCpu(root, { className: 'compilation' });
  assert.equal(busy.reservedCpuCores, 44);
  assert.equal(busy.reason, 'HSTACK_CPU_BUSY', 'the observed burst must consume the available CPU budget');
});

test('each compilation class passes its cold or exact learned CPU bound to the payload', linux, async t => {
  const memoryKiB = 64 * 1024 * 1024;
  const { root } = await fixture(t, { cpuCores: 48,
    readMemory: () => ({ availableMemoryKiB: memoryKiB, totalMemoryKiB: memoryKiB }) });
  const classes = [
    ['compilation', 6], ['compilation-ui', 6], ['compilation-ui-tsrs', 17],
    ['compilation-cli', 6], ['compilation-server', 6], ['package-dist', 3],
    ['gate-package-typecheck', 6], ['gate-declaration-comparison', 6], ['gate-final-recheck', 6],
  ];
  const entry = 'node scripts/workspaces/runTypeScriptCli.mjs';
  const component = 'apps/cli';
  const knownProjects = ['packages/protocol'];
  for (const [className, coldCores] of classes) {
    const observation = await (await acquire(root, 1, t, { className, component, entry, projects: knownProjects })).admit();
    await observation.report({ kind: 'slot-completed', status: 0, cpuMilliCores: 1000 });
    await requestAdmissionSample(root);
    await observation.release();
    while ((await requestAdmissionSample(root)).activeCount) await new Promise(resolve => setImmediate(resolve));
    for (const [projects, cores] of [[['apps/cli'], coldCores], [knownProjects, 2]]) {
      const result = await runAdmittedTask({ root, className, floorKiB: 1, machine: 'fixture', repoDir: root,
        component, entry, projects, noWait: true, requestedCpuCores: 'host', env: { GOMAXPROCS: '48' } }, async env => {
        assert.equal(env.GOMAXPROCS, String(cores), className + ' compiler bound');
        assert.equal((await requestAdmissionSample(root)).reservedCpuCores, cores, className + ' reservation');
        return 0;
      });
      assert.equal(result, 0);
      while ((await requestAdmissionSample(root)).activeCount) await new Promise(resolve => setImmediate(resolve));
    }
  }
});

test('cold preparers use their completed class CPU observations', linux, async t => {
  const { root } = await fixture(t);
  for (const className of ['package-dist', 'dependency-install', 'source-reload']) {
    const waiter = await acquire(root, 1, t, { className });
    const slot = await waiter.admit();
    assert.equal(slot.admitted.cpuCores, 3, className);
    await slot.release();
  }
});

test('commit-gate jobs use cold admission charges and learn under their own class', linux, async t => {
  const { resolveAdmissionCpuCost, resolveAdmissionDiskClass } = await import('../dev_targets/command_resources.mjs');
  const { resolveHeavyweightMemoryFloorKiB } = await import('../dev_targets/remote_commands.mjs');
  const gib = 1024 * 1024;
  for (const [className, diskClass, script, coldCores, coldGiB] of [
    ['gate-entry-loads', 'validation', 'commitTreeEntryLoads.mjs', 2, 3],
    ['gate-package-typecheck', 'compilation', 'commitPackageTypecheck.mjs', 6, 17],
    ['gate-declaration-comparison', 'compilation', 'commitGateTypecheck.mjs', 6, 23],
    ['gate-final-recheck', 'compilation', 'commitGateTypecheck.mjs', 6, 23],
  ]) {
    await t.test(className, async t => {
      const { root } = await fixture(t, {
        readMemory: () => ({ availableMemoryKiB: 64 * gib, totalMemoryKiB: 64 * gib }),
        admitDisk: () => ({ admitted: true }),
      });
      const component = '.';
      const entry = 'node scripts/workspaces/' + script;
      const projects = ['packages/protocol'];
      const identity = { className: diskClass, resourceClass: className, component, entry, projects };
      const key = name => JSON.stringify([name, component, entry, projects]);
      // Historical jobs in the disk class do not size this new resource class.
      await writeFile(join(root, 'identity-kernel-peaks.json'), JSON.stringify({
        [key(diskClass)]: [12 * gib],
        [key('@cpu:' + diskClass)]: [9000],
        ...(className === 'gate-final-recheck' ? { [key('gate-declaration-comparison')]: [2 * gib] } : {}),
      }));
      // The client still sends validation to retained brokers. Current
      // brokers reserve the gate's own scratch budget via resourceClass.
      assert.equal(resolveAdmissionDiskClass(className), className === 'gate-entry-loads' ? className : diskClass);
      assert.equal(resolveAdmissionCpuCost(className, ['--singleThreaded']), diskClass === 'compilation' ? 2 : coldCores);
      const floorKiB = resolveHeavyweightMemoryFloorKiB(className);
      const first = await (await acquire(root, floorKiB, t, identity)).admit();
      assert.equal(first.admitted.floorKiB, coldGiB * gib);
      assert.equal(first.admitted.cpuCores, coldCores);

      await first.report({ kind: 'slot-working-set', ...identity, peakKiB: 2.25 * gib });
      await first.report({ kind: 'slot-completed', status: 0, cpuMilliCores: 5000 });
      await requestAdmissionSample(root);
      await first.release();
      while ((await requestAdmissionSample(root)).activeCount) await new Promise(resolve => setImmediate(resolve));

      const next = await (await acquire(root, floorKiB, t, identity)).admit();
      assert.equal(next.admitted.floorKiB, 2.5 * gib);
      assert.equal(next.admitted.cpuCores, className === 'gate-entry-loads' ? coldCores : 8);
    });
  }
});

test('declaration comparison books its learned peak, not a class minimum', linux, async t => {
  const gib = 1024 * 1024;
  for (const resourceClass of ['gate-declaration-comparison', 'gate-final-recheck']) {
    await t.test(resourceClass, async t => {
      const { root } = await fixture(t, {
        readMemory: () => ({ availableMemoryKiB: 11 * gib, totalMemoryKiB: 64 * gib }),
        admitDisk: () => ({ admitted: true }),
      });
      const entry = 'node scripts/workspaces/checkCommitTypeCoherence.mjs';
      const projects = ['packages/protocol'];
      const key = JSON.stringify([resourceClass, '.', entry, projects]);
      await writeFile(join(root, 'identity-kernel-peaks.json'), JSON.stringify({ [key]: [10 * gib] }));
      const slot = await (await acquire(root, 17 * gib, t, { className: 'compilation', resourceClass, component: '.', entry, projects })).admit();
      assert.equal(slot.admitted.floorKiB, 10 * gib, 'the comparison books its own 10 GiB peak');
      await slot.release();
    });
  }
});

test('small validation jobs stay concurrent on a large host', { ...linux, timeout: 6000 }, async t => {
  const { root } = await fixture(t, { cpuCores: 128, readCpuPressure: () => 8 });
  const waiters = [];
  for (let index = 0; index < 24; index++) {
    waiters.push(await acquire(root, 1, t, { className: 'validation' }));
  }
  const snapshot = await requestAdmissionSample(root);
  assert.equal(snapshot.activeCount, 24);
  assert.equal(snapshot.reservedCpuCores, 24 * 3);
  for (const waiter of waiters) assert.equal((await waiter.admit()).admitted.cpuCores, 3);
  const oneWorker = await acquire(root, 1, t, { className: 'focused-validation' });
  assert.equal((await oneWorker.admit()).admitted.cpuCores, 1);
});

test('succession charges live zero and legacy CPU sockets before admitting reconnects', { ...linux, timeout: 6000 }, async t => {
  const { root, broker, memoryReaders } = await fixture(t);
  await broker.close();
  for (const [index, cpu] of [0, undefined].entries()) {
    const holder = createServer(socket => socket.on('error', () => {}));
    holder.listen(slotAddress(root, process.pid, 1, `00000000-0000-4000-8000-00000000000${index}`, cpu));
    await once(holder, 'listening');
    t.after(() => holder.close());
  }
  const successor = createAdmissionBroker({ root, ...memoryReaders, readCpuCapacity: () => 36, readCpuPressure: () => 2 });
  await successor.start();
  t.after(() => successor.close());
  const waiters = [];
  for (let index = 0; index < 8; index++) waiters.push(await acquire(root, 1, t, { className: 'validation' }));
  const snapshot = await requestAdmissionSample(root);
  assert.equal(snapshot.reservedCpuCores, 34);
  assert.equal(snapshot.activeCount, 2);
  assert.equal(snapshot.waitingCount, 8);
});

test('completed CPU usage sizes a queued identity and survives broker succession', { ...linux, timeout: 6000 }, async t => {
  const { root, broker, memoryReaders } = await fixture(t);
  const identity = { className: 'validation', component: 'ui', entry: 'synthetic.mjs', projects: ['apps/ui'] };
  const first = await (await acquire(root, 60, t, identity)).admit();
  const queued = await acquire(root, 60, t, identity);
  await first.report({ kind: 'slot-completed', status: 0, cpuMilliCores: 4500 });
  await requestAdmissionSample(root);
  await first.release();
  const learned = await queued.admit();
  assert.equal(learned.admitted.cpuCores, 7);
  await learned.release();
  await broker.close();
  const successor = createAdmissionBroker({ root, ...memoryReaders, readCpuCapacity: () => 128 });
  await successor.start();
  t.after(() => successor.close());
  const again = await (await acquire(root, 60, t, identity)).admit();
  assert.equal(again.admitted.cpuCores, 7);
});

test('the admission client reports payload-only CPU use from its dedicated cgroup', linux, async t => {
  let availableMemoryKiB = 100;
  const { root } = await fixture(t, { readMemory: () => ({ availableMemoryKiB, totalMemoryKiB: 100 }) });
  const uid = process.getuid();
  const scope = `/user.slice/user-${uid}.slice/user@${uid}.service/happier.slice/happier-jobs.slice/happier-jobs-${process.pid}-fixture.scope`;
  let usageUsec = 100_000_000;
  let now = 10_000;
  const read = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (path, ...args) => {
    if (path === '/proc/self/cgroup') return `0::${scope}\n`;
    if (path === `/sys/fs/cgroup${scope}/cpu.stat`) return `usage_usec ${usageUsec}\nuser_usec 0\n`;
    return read(path, ...args);
  });
  syncBuiltinESMExports();
  t.mock.method(performance, 'now', () => now);
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const identity = { className: 'validation', component: 'ui', entry: 'cpu-fixture.mjs', projects: ['apps/ui'] };
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const running = runAdmittedTask({ root, ...identity, machine: 'fixture', env: {},
    floorKiB: 60, repoDir: root, readJobPeakKiB: () => null }, async () => {
    started.resolve();
    await finish.promise;
    usageUsec += 1_200_000;
    now += 1_000;
    return 0;
  });
  await started.promise;
  availableMemoryKiB = 40;
  const queued = await acquire(root, 60, t, identity);
  assert.equal((await requestAdmissionSample(root)).waitingCount, 1);
  availableMemoryKiB = 100;
  finish.resolve();
  assert.equal(await running, 0);
  assert.equal((await queued.admit()).admitted.cpuCores, 2, '1.2 payload cores with 50% headroom round up to two');
});

test('missing, corrupt, and memory-only identity histories keep admitting with cold CPU charges', { ...linux, timeout: 6000 }, async t => {
  const identity = { className: 'validation', component: 'ui', entry: 'legacy.mjs', projects: ['apps/ui'] };
  const memoryKey = JSON.stringify(['validation', 'ui', 'legacy.mjs', ['apps/ui']]);
  const gib = 1024 * 1024;
  for (const [history, expectedFloor] of [
    [undefined, gib],
    ['{', gib],
    [JSON.stringify({ 'malformed-key': [4000], [memoryKey]: [2 * gib] }), 2 * gib],
    [JSON.stringify({ [memoryKey]: [2 * gib] }), 2 * gib],
  ]) {
    const { root } = await fixture(t, { readMemory: () => ({ availableMemoryKiB: 8 * gib, totalMemoryKiB: 8 * gib }) });
    if (history !== undefined) await writeFile(join(root, 'identity-kernel-peaks.json'), history);
    const client = await acquire(root, gib, t, identity);
    assert.equal((await requestAdmissionSample(root)).activeCount, 1, `history ${history} must not stall the acquire`);
    const held = await client.admit();
    assert.equal(held.admitted.floorKiB, expectedFloor);
    assert.equal(held.admitted.cpuCores, 3);
  }
});

test('canonical validation floors admit concurrent focused work up to exact capacity', linux, async t => {
  const { resolveRemoteCommandPolicy, resolveHeavyweightMemoryFloorKiB } = await import('../dev_targets/remote_commands.mjs');
  const repoRoot = fileURLToPath(new URL('../../../../../', import.meta.url));
  const policy = resolveRemoteCommandPolicy(['vitest', 'run', 'sources/utils/path/resolvePathRelativeToRoot.test.ts'],
    { repoRoot, cwd: join(repoRoot, 'apps/ui') });
  const floorKiB = resolveHeavyweightMemoryFloorKiB(policy.heavyClass, { machine: 'local' });
  const concurrentRuns = 3;
  // The command-resource owner sizes each class from its current measurements.
  // Admission must use that floor without introducing a controller margin.
  const capacityKiB = concurrentRuns * floorKiB;
  const readMemory = () => ({ availableMemoryKiB: capacityKiB, totalMemoryKiB: 64 * 1024 * 1024 });
  const { root, broker } = await fixture(t, {
    readMemory,
  });
  for (let index = 0; index < concurrentRuns; index++) {
    const client = await acquire(root, floorKiB, t);
    const sample = await request(root, { kind: 'sample' });
    await sample.next();
    sample.socket.destroy();
    assert.equal(broker.status().waitingCount, 0, 'fitting focused work must not queue behind its own oversized floor');
    await client.admit();
  }
  assert.equal(broker.status().activeCount, concurrentRuns);
  assert.equal(broker.status().waitingCount, 0);
  assert.equal(broker.status().reservedMemoryKiB, concurrentRuns * floorKiB);
});

test('an interrupted reservation reconnects with released capacity and publication priority', linux, async t => {
  const { root, broker } = await fixture(t);
  const locks = [{ path: join(root, 'publication.lock') }];
  let interrupted = false;
  let offeredPeer;
  const nativeWrite = Socket.prototype.write;
  // Close the remote peer after publication acquisition and slot bind, before
  // ready reaches the broker. Local destruction would not deliver input EOF.
  t.mock.method(Socket.prototype, 'write', function (chunk, ...args) {
    if (!interrupted && typeof chunk === 'string' && chunk.startsWith('{')) {
      const response = JSON.parse(chunk);
      if (response.kind === 'reserved') offeredPeer = this;
      if (response.kind === 'ready') {
        interrupted = true;
        offeredPeer.destroy();
        return false;
      }
    }
    return nativeWrite.call(this, chunk, ...args);
  });
  let payloads = 0;
  const options = { root, className: 'validation', floorKiB: 100, machine: 'fixture',
    repoDir: root, cacheBaseDir: root, locks, env: {}, noWait: true };
  const publish = () => runAdmittedTask(options, async () => {
    payloads += 1;
    assert.equal(broker.status().reservedMemoryKiB, 100);
    assert.equal((await tryWorkspaceBuildResources({ locks })).acquired, false,
      'the payload retains actual publication custody after reconnect');
    return payloads;
  });
  assert.equal(await publish(), 1);
  assert.equal(interrupted, true);
  assert.equal((await requestAdmissionSample(root)).activeCount, 0,
    'the interrupted offer and completed payload leave no reservation');
  assert.equal(await publish(), 2, 'a second publication can reacquire the same capacity and lock');
  const unlocked = await tryWorkspaceBuildResources({ locks });
  try { assert.equal(unlocked.acquired, true); }
  finally { await unlocked.release?.(); }
});

test('a broker a client starts for a non-host root keeps its legacy lock under that root and exits when the root is removed', linux, async t => {
  // 2026-11-17 20:47Z: a broker a test client started for its private root took the
  // host-wide legacy lock, and the controller's real successor waited behind it (8 min).
  // The client starts the broker exactly as in a test run (inheriting this runner's env).
  const root = await mkdtemp('/tmp/happier-broker-isolated-');
  await chmod(root, 0o700);
  t.after(() => rm(root, { recursive: true, force: true }));
  const brokers = () => fs.readdirSync('/proc').filter(name => /^\d+$/.test(name)).filter(pid => {
    try { return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').includes(root); } catch { return false; }
  });
  t.after(() => { for (const pid of brokers()) process.kill(Number(pid), 'SIGKILL'); });
  const started = await Promise.race([connectAdmissionBroker(root).then(socket => { socket.destroy(); return 'ready'; }),
    new Promise(resolve => setTimeout(() => resolve('not ready within 10 s'), 10_000))]);
  assert.equal(started, 'ready', 'the broker starts without waiting on the host-wide legacy lock');
  assert.equal(brokers().length, 1);
  const probe = spawnSync('flock', ['--nonblock', join(root, 'old-admission.lock'), 'true']);
  assert.equal(probe.status, 1, 'the broker holds its legacy lock under its own root');
  await rm(root, { recursive: true, force: true });
  const deadline = Date.now() + 10_000;
  while (brokers().length && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(brokers().length, 0, 'removing its root stops the broker');
});

function otherUserCommand(command, args) {
  return process.geteuid() === 0
    ? ['runuser', ['--user', 'nobody', '--', command, ...args]]
    : ['sudo', ['-n', '--user=nobody', '--', command, ...args]];
}

async function request(root, value) {
  const socket = createConnection(brokerAddress(root));
  const lines = createInterface({ input: socket });
  const iterator = lines[Symbol.asyncIterator]();
  await once(socket, 'connect');
  socket.write(JSON.stringify(value) + '\n');
  return { socket, next: async expectedKind => {
    let response;
    // Queue, capacity-wait and held notices are diagnostic; these broker assertions consume decisions.
    do { response = JSON.parse((await iterator.next()).value); } while (response.kind !== expectedKind && ['queued', 'capacity-wait', 'held'].includes(response.kind));
    return response;
  } };
}

async function acquire(root, floorKiB, t, extra = {}) {
  const client = await request(root, { kind: 'acquire', className: 'validation',
    cpuCost: HEAVYWEIGHT_COMMAND_RESOURCES[extra.commandClass ?? extra.className ?? 'native-source-test']?.cpuCores ?? 'host', floorKiB,
    pid: process.pid, repoDir: root, cacheBaseDir: root, locks: [], env: {}, ...extra });
  t.after(() => client.socket.destroy());
  // A grant models a delayed launcher until a test explicitly starts its payload.
  const admit = async (beforeReady, expectedKind = 'admitted', startPayload = false, reportsPayloadStart = true) => {
    const reserved = await client.next();
    assert.equal(reserved.kind, 'reserved');
    await beforeReady?.();
    const peers = new Set();
    const server = createServer(socket => {
      peers.add(socket);
      socket.on('close', () => peers.delete(socket));
      socket.on('error', () => socket.destroy());
    });
    const release = async () => {
      for (const peer of peers) peer.destroy();
      client.socket.destroy();
      await new Promise(resolve => server.close(resolve));
    };
    t.after(release);
    server.listen(reserved.slotAddress);
    await once(server, 'listening');
    client.socket.write(JSON.stringify({ kind: 'ready', ...(reportsPayloadStart ? { reportsPayloadStart } : {}) }) + '\n');
    const admitted = await client.next(expectedKind);
    if (admitted.releasedReservation) await new Promise(resolve => server.close(resolve));
    assert.equal(admitted.kind, expectedKind);
    // A slot line from the client (as runAdmittedTask writes working-set and completion metadata).
    const report = line => Promise.all([...peers].map(peer => new Promise(done => peer.write(JSON.stringify(line) + '\n', done))));
    if (admitted.kind === 'admitted' && !peers.size) await once(server, 'connection');
    if (startPayload && admitted.kind === 'admitted') {
      await report({ kind: 'slot-started' });
      // Give the broker an I/O turn before advancing the synthetic clock.
      // The next offer or measured credit is the evidence of consumption.
      await requestAdmissionSample(root);
    }
    return { admitted, reserved, release, report, slotAddress: reserved.slotAddress };
  };
  return { ...client, admit, start: () => admit(undefined, 'admitted', true) };
}

test('a measured launcher keeps the grant through payload start on its own slot', linux, async t => {
  const { root } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB: 88, totalMemoryKiB: 100 }),
    readSlotWorkingSetKiB: () => 12, readSlotMemoryPeakBytes: () => 16 * 1024,
  });
  const held = await (await acquire(root, 60, t, { pid: 23001 })).admit();
  const probe = () => acquire(root, 40, t, { noWait: true, pid: 23002 });
  assert.equal((await (await probe()).next()).reason, 'HSTACK_MEMORY_BUSY', 'READY alone is not payload start');
  await held.report({ kind: 'slot-started' });
  await (await (await probe()).admit()).release();
  await held.release();
});

for (const reportsStart of [false, true]) test(reportsStart
  ? 'a current client retains the launch bound through launcher CPU work and payload start'
  : 'a legacy client credits resident pages only after its scope shows sustained work', linux, async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  t.mock.timers.enable({ apis: ['setInterval'] });
  let cpuUsec = 100;
  const { root } = await fixture(t, {
    readSlotCpuUsageUsec: () => cpuUsec, readSlotWorkingSetKiB: () => 12,
  });
  const held = await (await acquire(root, 60, t, { pid: 23001 })).admit(undefined, 'admitted', false, reportsStart);
  for (const progress of [false, false, true]) {
    now += 60_000;
    if (progress) cpuUsec += 60_000_000;
    t.mock.timers.tick(60_000);
    const measured = progress && !reportsStart;
    await sampleHolderWorkingSet(root, t, measured ? 12 : 0);
    assert.equal((await requestAdmissionSample(root)).reservedMemoryKiB, 60);
  }
  if (reportsStart) {
    await held.report({ kind: 'slot-started' });
    await sampleHolderWorkingSet(root, t, 12);
    assert.equal((await requestAdmissionSample(root)).reservedMemoryKiB, 60);
  }
  await held.release();
});

test('the admitted task credits resident pages from inside its real payload', linux, async t => {
  const { root } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB: 88, totalMemoryKiB: 100 }),
    readSlotWorkingSetKiB: () => 12, readSlotMemoryPeakBytes: () => 16 * 1024,
  });
  const result = await runAdmittedTask({ root, floorKiB: 60, repoDir: root, env: {},
    className: 'validation', component: '.', entry: 'node measured-worker.mjs' }, async () => {
    const next = await acquire(root, 40, t, { noWait: true, pid: 23002 });
    const holder = await next.admit();
    assert.equal((await requestAdmissionSample(root)).reservedMemoryKiB, 100,
      'the running grant and the pending launch fill the host');
    await holder.release();
    return 0;
  });
  assert.equal(result, 0);
});

test('Playwright reserves the largest measured class peak and falls back until the first measured run', linux, async t => {
  const gib = 1024 * 1024;
  const peak = 107005496;
  const { root, broker, memoryReaders } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB: 185 * gib, totalMemoryKiB: 185 * gib }),
    readSlotWorkingSetKiB: () => 4 * gib,
  });
  const resourceClass = 'playwright-ui';
  const identity = { className: resourceClass, resourceClass, component: 'packages/tests', projects: ['.'] };
  const entry = 'node playwright ui.mjs';
  const key = command => JSON.stringify([resourceClass, identity.component, command, identity.projects]);
  await writeFile(join(root, 'identity-kernel-peaks.json'), JSON.stringify({
    [key(entry)]: [peak, 77596240],
    [key('node playwright voice.mjs')]: [9 * gib],
    [JSON.stringify(['package-dist', identity.component, entry, identity.projects])]: [160 * gib],
  }));

  const first = await (await acquire(root, 8 * gib, t, { ...identity, entry, pid: 23111 })).admit();
  assert.equal(first.reserved.floorKiB, 102.5 * gib);
  assert.equal((await requestAdmissionSample(root)).reservedMemoryKiB, first.reserved.floorKiB);
  const second = await acquire(root, 8 * gib, t, {
    ...identity, entry: 'node playwright voice.mjs', pid: 23112, noWait: true,
  });
  assert.equal((await second.next()).reason, 'HSTACK_MEMORY_BUSY');
  await first.report({ kind: 'slot-started' });
  await sampleHolderWorkingSet(root, t, 4 * gib);
  await first.release();
  const success = await (await acquire(root, 8 * gib, t, { ...identity, entry, pid: 23114 })).admit();
  await success.report({ kind: 'slot-working-set', ...identity, entry, peakKiB: 11571440 });
  await success.report({ kind: 'slot-completed', status: 0 });
  await success.release();
  while ((await requestAdmissionSample(root)).activeCount) await new Promise(resolve => setImmediate(resolve));
  const ready = await (await acquire(root, 8 * gib, t, {
    ...identity, entry: 'node playwright fresh.mjs', pid: 23113,
  })).admit();
  assert.equal(ready.reserved.floorKiB, 11.5 * gib);
  await ready.report({ kind: 'slot-working-set', ...identity, entry: 'node playwright fresh.mjs', peakKiB: peak });
  // An OOM-killed run stopped early and does not price the class.
  await ready.report({ kind: 'slot-completed', status: 137 });
  await ready.release();
  while ((await requestAdmissionSample(root)).activeCount) await new Promise(resolve => setImmediate(resolve));
  await broker.close();
  const successor = createAdmissionBroker({ root, ...memoryReaders });
  assert.equal(successor.recordedIdentityFloorKiB({ ...identity, entry, floorKiB: 8 * gib }), 11.5 * gib);
  assert.match(await readFile(join(root, 'completed-slot-memory.jsonl'), 'utf8'), /"exitCode":137/);
});

test('legacy Playwright history prices only measured completions across entry points', linux, async t => {
  const { root, broker } = await fixture(t);
  const identity = { className: 'validation', resourceClass: 'playwright-ui', component: 'packages/tests', projects: ['.'] };
  const key = command => JSON.stringify([identity.resourceClass, identity.component, command, identity.projects]);
  await writeFile(join(root, 'identity-kernel-peaks.json'), JSON.stringify({
    [key('node heartbeat.mjs')]: [107005496],
    [key('playwright')]: [77596240, 11571440],
  }));
  await writeFile(join(root, 'completed-slot-memory.jsonl'), [
    { ...identity, peakWorkingSetKiB: 107005496, exitCode: 137 },
    { ...identity, peakWorkingSetKiB: 77596240 },
    { ...identity, peakWorkingSetKiB: 11571440, exitCode: 0 },
  ].map(row => JSON.stringify(row)).join('\n'));
  assert.equal(broker.recordedIdentityFloorKiB({ ...identity, entry: 'playwright' }), 11.5 * 1024 * 1024);
});

test('exact Vitest uses live host memory during setup, setup failure and the last test group', linux, async t => {
  const { runTest } = await import('../../../../../scripts/testing/runExactTree.mjs');
  captureRecoveryClock(t);
  const gib = 1024 * 1024;
  const peak = 5.25 * gib;
  const identity = { className: 'focused-validation-cli', component: 'apps/cli', entry: 'vitest', projects: ['.'] };
  const key = JSON.stringify([identity.className, identity.component, identity.entry, identity.projects]);
  const { root } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB: 16 * gib, totalMemoryKiB: 100 * gib,
      hostAvailableMemoryKiB: 16 * gib, hostTotalMemoryKiB: 100 * gib }),
    readSlotWorkingSetKiB: pid => pid === process.pid ? 2 * gib : null,
  });
  await writeFile(join(root, 'identity-kernel-peaks.json'), JSON.stringify({ [key]: [peak] }));
  const vitest = fileURLToPath(new URL('../../../../../node_modules/vitest/vitest.mjs', import.meta.url));
  const tests = ['unit.test.ts', 'last.integration.test.ts'];
  await writeFile(join(root, 'vitest.config.mjs'), 'export default { test: { globals: true } };');
  await writeFile(join(root, 'vitest.source.integration.config.ts'), 'export default { test: { globals: true } };');
  await writeFile(join(root, tests[0]), "test('unit', () => expect(true).toBe(true));");
  await writeFile(join(root, tests[1]), `
    beforeEach(() => { if (process.env.FAIL_SETUP) throw new Error('fixture unavailable'); });
    test('integration', async () => {
      const { promisify } = await import('node:util');
      const { execFile } = await import('node:child_process');
      const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e',
        "import { requestAdmissionSample } from '${new URL('./admission_client.mjs', import.meta.url).href}';" +
        "console.log((await requestAdmissionSample(process.cwd())).reservedMemoryKiB);"]);
      expect(Number(stdout)).toBe(${5.5 * gib});
    });
  `);
  const result = await runAdmittedTask({ root, repoDir: root, env: { ...process.env }, floorKiB: 2 * gib,
    settleStalledPayload: true, ...identity }, async env => {
    const run = fail => runTest({ phase: 'GREEN', expected: 0, cwd: root, component: identity.component,
      command: [process.execPath, vitest, 'run', ...tests], tests, env: { ...env, FAIL_SETUP: fail } });
    // The unit group ran a body, but the integration group failed in setup.
    await assert.rejects(run('1'), { code: 'exact-tree-test-setup-failed' });
    await sampleHolderWorkingSet(root, t, 2 * gib);
    assert.equal((await requestAdmissionSample(root)).reservedMemoryKiB, 5.5 * gib);
    const duringSetup = await acquire(root, 4 * gib, t, { pid: 23166, noWait: true, cpuCost: 1 });
    assert.equal((await duringSetup.next()).reason, 'HSTACK_MEMORY_BUSY');
    await run('');
    const resumed = await acquire(root, 4 * gib, t, { pid: 23166, noWait: true, cpuCost: 1 });
    assert.equal((await resumed.next()).reason, 'HSTACK_MEMORY_BUSY');
    return 0;
  });
  assert.equal(result, 0);
});

test('a live focused setup retains its keyed peak when the broker adopts its slot', linux, async t => {
  const gib = 1024 * 1024;
  const peak = 5.25 * gib;
  const identity = { className: 'focused-validation-cli', component: 'apps/cli', entry: 'vitest', projects: ['.'] };
  const key = JSON.stringify([identity.className, identity.component, identity.entry, identity.projects]);
  const readSlotWorkingSetKiB = () => peak / 2;
  const { root, broker, memoryReaders } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB: 60 * gib, totalMemoryKiB: 100 * gib }), readSlotWorkingSetKiB,
  });
  await writeFile(join(root, 'identity-kernel-peaks.json'), JSON.stringify({ [key]: [peak] }));
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const task = runAdmittedTask({ root, repoDir: root, env: {}, floorKiB: 2 * gib, ...identity }, () => {
    started.resolve();
    return finish.promise;
  });
  t.after(async () => { finish.resolve(0); await task; });
  await Promise.race([started.promise, task.then(() => assert.fail('focused job exited before setup'))]);
  await broker.close();
  const successor = createAdmissionBroker({ root, ...memoryReaders, readSlotWorkingSetKiB, readCpuCapacity: () => 128 });
  t.after(() => successor.close());
  await successor.start();
  await sampleHolderWorkingSet(root, t, peak / 2);
  assert.equal((await requestAdmissionSample(root)).reservedMemoryKiB, 5.5 * gib);
});

test('three measured jobs on nl1 retain growth room after a dip', linux, async t => {
  const gib = 1024 * 1024;
  // The three outer classes are from nl1. Their 49.5 GiB grants have
  // distinct working-set peaks and 10 GiB of current resident memory.
  const usage = new Map([[23001, 4.5], [23002, 2.5], [23003, 3]]);
  let free = 80;
  const { root, broker } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB: (free - 8) * gib, totalMemoryKiB: 100 * gib,
      hostAvailableMemoryKiB: free * gib, hostTotalMemoryKiB: 125 * gib }),
    readSlotWorkingSetKiB: pid => usage.has(pid) ? usage.get(pid) * gib : null,
    readSlotMemoryPeakBytes: () => 16 * gib * 1024,
  });
  const holders = [];
  for (const [pid, floor, className] of [[23001, 17, 'compilation'], [23002, 12, 'compilation-ui-tsrs'], [23003, 20.5, 'validation']]) {
    holders.push(await (await acquire(root, floor * gib, t, { pid, className })).start());
  }
  for (const [pid, peak] of [[23001, 9], [23002, 8], [23003, 13]]) {
    const current = usage.get(pid);
    usage.set(pid, peak);
    await sampleHolderWorkingSet(root, t, (10 - current + peak) * gib, holders.length);
    usage.set(pid, current);
  }
  free = emergencyKiB / gib + 14.5;
  const start = await acquire(root, 14.5 * gib, t, { pid: 23005, queueFirst: true, noWait: true });
  assert.equal((await start.next()).reason, 'HSTACK_MEMORY_BUSY');
  assert.equal(broker.status().unreservedMemoryKiB, 0);
  const late = await acquire(root, 4 * gib, t, { pid: 23006, noWait: true });
  assert.equal((await late.next()).reason, 'HSTACK_MEMORY_BUSY', 'the running workload still owns the available memory');
  await holders.pop().release();
  assert.equal((await requestAdmissionSample(root)).unreservedMemoryKiB, 0);
  assert.equal((await requestAdmissionSample(root)).activeCount, 2);
  for (const holder of holders) await holder.release();
});

test('linux1 keeps growth room across six focused CLI starts in four seconds', linux, async t => {
  const gib = 1024 * 1024;
  const peak = Math.ceil(6.4 * gib);
  const identity = { className: 'focused-validation-cli', component: 'apps/cli', entry: 'vitest', projects: ['.'] };
  const key = JSON.stringify([identity.className, identity.component, identity.entry, identity.projects]);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const { root } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB: 29 * gib, totalMemoryKiB: 30 * gib,
      hostAvailableMemoryKiB: 29 * gib, hostTotalMemoryKiB: 30 * gib }),
    readSlotWorkingSetKiB: () => 1024,
  });
  await writeFile(join(root, 'identity-kernel-peaks.json'), JSON.stringify({ [key]: [peak] }));
  const holders = [];
  for (let i = 0; i < 6; i++) {
    now += 650;
    const offer = await acquire(root, gib, t, { ...identity, noWait: true, pid: 42000 + i });
    if (i >= 3) {
      assert.equal((await offer.next()).reason, 'HSTACK_MEMORY_BUSY');
    } else {
      const holder = await offer.start();
      assert.equal(holder.reserved.floorKiB, 6.5 * gib);
      holders.push(holder);
    }
  }
  await holders.pop().release();
  const replacement = await (await acquire(root, gib, t, { ...identity, noWait: true, pid: 42006 })).start();
  await replacement.release();
  for (const holder of holders) await holder.release();
});

// nl3 2026-12-23: idle browsers held about 0.3 GiB each and reserved their 8 GiB
// class peak, so a 21.5 GiB compile waited beside 79 GB of free memory.
async function browserHost(t, { roomGiB, browsers }) {
  const gib = 1024 * 1024;
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  t.mock.timers.enable({ apis: ['setInterval'] });
  const cpuUsec = new Map();
  const busy = new Set();
  const { root } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB: Math.ceil(emergencyKiB) + roomGiB * gib, totalMemoryKiB: 256 * gib,
      hostAvailableMemoryKiB: Math.ceil(emergencyKiB) + roomGiB * gib, hostTotalMemoryKiB: 256 * gib }),
    readSlotCpuUsageUsec: pid => cpuUsec.get(pid) ?? null,
    readSlotWorkingSetKiB: pid => cpuUsec.has(pid) ? gib : null,
  });
  const start = async (pid, floorGiB, extra) => {
    cpuUsec.set(pid, 0);
    return (await acquire(root, floorGiB * gib, t, { pid, cpuCost: 1, ...extra })).start();
  };
  const running = [];
  for (let i = 0; i < browsers; i++) running.push(await start(52000 + i, 8, { resourceClass: 'qa-browser' }));
  return { root, gib, busy, running, start,
    minutes: async count => {
      for (let i = 0; i < count; i++) {
        now += 60_000;
        for (const pid of busy) cpuUsec.set(pid, cpuUsec.get(pid) + 30_000_000);
        t.mock.timers.tick(60_000);
      }
      await requestAdmissionSample(root);
    },
    offer: (floorGiB, extra) => acquire(root, floorGiB * gib, t, { cpuCost: 1, noWait: true, ...extra }) };
}

test('idle QA browsers leave their unused memory to a job that fits', linux, async t => {
  const host = await browserHost(t, { roomGiB: 25, browsers: 3 });
  assert.equal((await (await host.offer(21)).next()).reason, 'HSTACK_MEMORY_BUSY', 'a browser that just started may still grow');
  await host.minutes(2);
  assert.equal((await (await host.offer(26)).next()).reason, 'HSTACK_MEMORY_BUSY', 'the 10 GB emergency level stays free');
  const [first, second] = await Promise.all([host.offer(21), host.offer(21)]);
  const compile = await first.admit();
  assert.equal((await second.next()).reason, 'HSTACK_MEMORY_BUSY', 'two starting jobs cannot take the same free memory');
  await compile.release();
  host.busy.add(52000);
  await host.minutes(1);
  assert.equal((await (await host.offer(21)).next()).reason, 'HSTACK_MEMORY_BUSY', 'a browser in use may grow to its peak again');
});

test('an idle QA browser still counts with its measured use after a broker handover', { ...linux, timeout: 6000 }, async t => {
  const gib = 1024 * 1024;
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  t.mock.timers.enable({ apis: ['setInterval'] });
  const readers = { readSlotCpuUsageUsec: () => 0, readSlotWorkingSetKiB: () => gib };
  const { root, broker, memoryReaders } = await fixture(t, { ...readers,
    readMemory: () => ({ availableMemoryKiB: 20 * gib, totalMemoryKiB: 256 * gib }) });
  const opened = Promise.withResolvers();
  const close = Promise.withResolvers();
  const browser = runAdmittedTask({ root, className: 'qa-browser', floorKiB: 8 * gib, repoDir: root, env: {} }, async () => {
    opened.resolve();
    await close.promise;
    return 0;
  });
  browser.catch(opened.reject);
  let successor;
  try {
    await opened.promise;
    await broker.close();
    successor = createAdmissionBroker({ root, oldLockPath: join(root, 'old-admission.lock'),
      ...memoryReaders, ...readers, readCpuCapacity: () => 128 });
    await successor.start();
    await sampleHolderWorkingSet(root, t, gib);
    assert.equal((await requestAdmissionSample(root)).reservedMemoryKiB, 8 * gib);
    for (let i = 0; i < 2; i++) { now += 60_000; t.mock.timers.tick(60_000); }
    assert.equal((await requestAdmissionSample(root)).reservedMemoryKiB, gib);
  } finally {
    close.resolve();
    await browser;
    await successor?.close();
  }
});

test('an idle compiler keeps room for its peak', linux, async t => {
  const host = await browserHost(t, { roomGiB: 25, browsers: 0 });
  await host.start(52100, 20, { className: 'compilation' });
  await host.minutes(3);
  assert.equal((await (await host.offer(7)).next()).reason, 'HSTACK_MEMORY_BUSY');
});

for (const queueFirst of [true, false]) test(`jobs that end before a ${queueFirst ? 'protected' : 'younger'} memory head starts may pass it, and never delay it`, linux, async t => {
  const host = await browserHost(t, { roomGiB: 30, browsers: 0 });
  const timed = p99DurationMs => ({ durationClass: 'validation', p99DurationMs });
  const holder = await host.start(52200, 20, timed(10 * 60_000));
  const head = await acquire(host.root, 25 * host.gib, t, { cpuCost: 1, queueFirst });
  const short = await (await host.offer(5, timed(5 * 60_000))).admit();
  assert.equal((await (await host.offer(5, timed(11 * 60_000))).next()).reason, 'HSTACK_MEMORY_BUSY', 'it would delay the head');
  assert.equal((await (await host.offer(5)).next()).reason, 'HSTACK_MEMORY_BUSY', 'an unknown duration would risk delaying the head');
  await short.release();
  await host.minutes(6);
  assert.equal((await (await host.offer(5, timed(5 * 60_000))).next()).reason, 'HSTACK_MEMORY_BUSY',
    'a stream of short jobs stops as the head approaches its start');
  await holder.release();
  await (await head.admit()).release();
});

test('a browser in use does not make a protected head hold memory it cannot use yet', linux, async t => {
  const host = await browserHost(t, { roomGiB: 30, browsers: 1 });
  host.busy.add(52000);
  await host.minutes(2);
  const head = await acquire(host.root, 25 * host.gib, t, { cpuCost: 1, queueFirst: true });
  await (await (await host.offer(8, { durationClass: 'validation', p99DurationMs: 60_000 })).admit()).release();
  await host.running[0].release();
  await (await head.admit()).release();
});

test('live emergency credits only resident pages after payload start', linux, async t => {
  const gib = 1024 * 1024;
  let resident = 0;
  const { root } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB: emergencyKiB + 12 * gib - resident,
      hostAvailableMemoryKiB: emergencyKiB + 12 * gib - resident, totalMemoryKiB: 256 * gib, hostTotalMemoryKiB: 256 * gib }),
    readProcesses: () => new Map([[33001, { pid: 33001, parentPid: 1, pssKiB: resident }]]),
  });
  const retained = { noWait: true, autoHostMemoryFloorKiB: 25 * gib };
  const first = await (await acquire(root, 8 * gib, t, { ...retained, pid: 33001 })).admit();
  assert.equal((await (await acquire(root, 4 * gib + 1, t, { noWait: true })).next()).reason, 'HSTACK_MEMORY_BUSY');
  const second = await (await acquire(root, 4 * gib, t, { noWait: true })).admit();
  assert.equal((await requestAdmissionSample(root)).unreservedMemoryKiB, 0);
  resident = 3 * gib;
  await first.report({ kind: 'slot-started' });
  assert.equal((await (await acquire(root, 1, t, { noWait: true })).next()).reason, 'HSTACK_MEMORY_BUSY');
  await second.release();
  const third = await (await acquire(root, 4 * gib, t, { noWait: true })).admit();
  await third.release();
  assert.equal((await requestAdmissionSample(root)).activeCount, 1);
  await first.release();
});

for (const [resourceClass, component, other] of [
  ['focused-validation', 'packages/protocol', 'packages/tests'],
  ['focused-validation-ui', 'apps/ui', 'apps/ui'],
  ['focused-validation-cli', 'apps/cli', 'apps/cli'],
]) test(`${resourceClass} keeps a slow command's kernel peak off measured unit runs without shrinking cold offers`, linux, async t => {
  let peakKiB = 4583516;
  const { root, broker, memoryReaders } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB: 14_000_000, totalMemoryKiB: 22_547_208 }),
    readSlotMemoryPeakBytes: () => peakKiB * 1024,
  });
  const identity = { className: 'validation', resourceClass, component, entry: 'vitest', projects: ['.'] };
  const heavy = { ...identity, component: other, entry: other === component ? 'node scripts/runVitestShards.mjs' : 'vitest' };
  async function complete(request) {
    const slot = await (await acquire(root, 1048576, t, request)).admit();
    await slot.report({ kind: 'slot-completed', status: 0 });
    await slot.release();
    while ((await requestAdmissionSample(root)).activeCount) await new Promise(resolve => setImmediate(resolve));
  }
  await complete(heavy);
  peakKiB = 1069844;
  await complete(identity);
  await broker.close();
  const successor = createAdmissionBroker({ root, ...memoryReaders, readCpuCapacity: () => 128, readCpuPressure: () => 0 });
  await successor.start();
  t.after(() => successor.close());
  for (const [command, expected] of [[identity, 1069844], [heavy, 4583516], [{ ...identity, entry: 'node unknown.mjs' }, 4583516]]) {
    const request = { ...command, floorKiB: 1048576 };
    const sample = await requestAdmissionSample(root, { kind: 'sample', identity: request });
    assert.equal(sample.identityFloorKiB, expected, component);
    const slot = await (await acquire(root, request.floorKiB, t, { ...request, noWait: true })).admit();
    assert.equal(slot.reserved.floorKiB, expected);
    await slot.release();
  }
});

for (const sampled of [true, false]) test(sampled
  ? 'a closely sampled job is priced without its page cache'
  : 'a job with a gap in its samples keeps its kernel peak', linux, async t => {
  const gib = 1024 * 1024;
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const { root } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB: 48 * gib, totalMemoryKiB: 64 * gib }),
    readSlotWorkingSetKiB: () => 3 * gib, readSlotMemoryPeakBytes: () => 5 * gib * 1024,
  });
  const identity = { className: 'source-bundle', component: '.', entry: 'node build.mjs', projects: ['.'] };
  const job = await (await acquire(root, 8 * gib, t, identity)).start();
  for (const elapsedMs of [1_000, sampled ? 1_000 : 10_000, 1_000]) {
    now += elapsedMs;
    await sampleHolderWorkingSet(root, t, 3 * gib);
  }
  await job.report({ kind: 'slot-completed', status: 0 });
  await job.release();
  while ((await requestAdmissionSample(root)).activeCount) await new Promise(resolve => setImmediate(resolve));
  const next = await requestAdmissionSample(root, { kind: 'sample',
    identity: { ...identity, resourceClass: identity.className, floorKiB: 8 * gib } });
  assert.equal(next.identityFloorKiB, (sampled ? 3 : 5) * gib);
});

test('job-scope kernel peak sizes the next command in its class, across a broker restart', linux, async t => {
  const gib = 1024 * 1024;
  const { root, broker, memoryReaders } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB: 48 * gib, totalMemoryKiB: 64 * gib }),
    readSlotMemoryPeakBytes: () => 3 * gib * 1024 + 1,
  });
  const identity = { className: 'source-bundle', component: '.', entry: 'node build.mjs', projects: ['.'] };
  const first = await (await acquire(root, 8 * gib, t, identity)).admit();
  assert.equal(first.reserved.floorKiB, 8 * gib);
  await first.report({ kind: 'slot-working-set', ...identity, peakKiB: gib });
  await first.report({ kind: 'slot-completed', status: 0 });
  await first.release();
  while ((await requestAdmissionSample(root)).activeCount) await new Promise(resolve => setImmediate(resolve));
  await broker.close();
  const successor = createAdmissionBroker({ root, ...memoryReaders, readCpuCapacity: () => 128, readCpuPressure: () => 0 });
  await successor.start();
  t.after(() => successor.close());
  const next = { ...identity, entry: 'node build-other.mjs', resourceClass: identity.className, floorKiB: 8 * gib };
  const sample = await requestAdmissionSample(root, { kind: 'sample', identity: next });
  assert.equal(sample.identityFloorKiB, 3 * gib + 1);
  const grant = await (await acquire(root, next.floorKiB, t, { ...next, noWait: true })).admit();
  assert.equal(grant.reserved.floorKiB, sample.identityFloorKiB);
  await grant.release();
});

// ITERATION 2026-12-23: whole-suite App runs exit 1 on known test failures and
// still use their full memory. Only a killed, signalled or OOM run (>= 128) is not a measurement.
test('a run that finished on its own with test failures is a memory measurement; a killed run is not', linux, async t => {
  const gib = 1024 * 1024;
  let peakKiB = 11 * gib;
  const { root } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB: 96 * gib, totalMemoryKiB: 128 * gib }),
    readSlotMemoryPeakBytes: () => peakKiB * 1024,
  });
  const identity = { className: 'source-bundle', component: 'apps/ui', entry: 'vitest', projects: ['apps/ui'] };
  const complete = async status => {
    const slot = await (await acquire(root, 2 * gib, t, identity)).admit();
    await slot.report({ kind: 'slot-completed', status });
    await slot.release();
    while ((await requestAdmissionSample(root)).activeCount) await new Promise(resolve => setImmediate(resolve));
  };
  const floor = async () => (await requestAdmissionSample(root, { kind: 'sample',
    identity: { ...identity, resourceClass: identity.className, floorKiB: 2 * gib } })).identityFloorKiB;
  await complete(1);
  assert.equal(await floor(), 11 * gib);
  peakKiB = 40 * gib;
  await complete(137);
  assert.equal(await floor(), 11 * gib);
});

// windows2-linux 2026-12-23: a source-bundle booked at 12 GiB was OOM-killed at
// 13.7 GiB and recorded nothing, so its class kept booking 12 GiB.
test('a run killed for memory raises its class booking to that peak until the record ages out', linux, async t => {
  const gib = 1024 * 1024;
  let peakKiB = 12 * gib;
  let oomKills = 0;
  const { root } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB: 96 * gib, totalMemoryKiB: 128 * gib }),
    readSlotMemoryPeakBytes: () => peakKiB * 1024,
    readSlotOomKillCount: () => oomKills,
  });
  const identity = { className: 'source-bundle', component: 'apps/ui', entry: 'vitest', projects: ['apps/ui'] };
  const run = async status => {
    const slot = await (await acquire(root, 2 * gib, t, identity)).admit();
    if (status !== undefined) await slot.report({ kind: 'slot-completed', status });
    await slot.release();
    while ((await requestAdmissionSample(root)).activeCount) await new Promise(resolve => setImmediate(resolve));
  };
  const floor = async () => (await requestAdmissionSample(root, { kind: 'sample',
    identity: { ...identity, resourceClass: identity.className, floorKiB: 2 * gib } })).identityFloorKiB;
  await run(0);
  assert.equal(await floor(), 12 * gib);
  // The kernel killed the payload, then its holder: no terminal status arrives.
  peakKiB = Math.round(13.7 * gib);
  oomKills = 1;
  await run();
  assert.equal(await floor(), Math.round(13.7 * gib), 'a memory kill is a lower bound for the class');
  oomKills = 0;
  peakKiB = 12 * gib;
  for (let index = 0; index < 64 && await floor() !== 12 * gib; index += 1) await run(0);
  assert.equal(await floor(), 12 * gib, 'the memory-kill record ages out like any other measurement');
});

// nl3 2026-12-23: an exact App suite (raised to compilation because two of its
// tests run the compiler) peaked at 23.5 GiB and every typecheck booked that.
test('a compiler test suite keeps its own peak and never sizes ordinary compilation', linux, async t => {
  const gib = 1024 * 1024;
  let peakKiB = 23.5 * gib;
  const { root } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB: 96 * gib, totalMemoryKiB: 128 * gib }),
    readSlotMemoryPeakBytes: () => peakKiB * 1024,
  });
  const suite = { className: 'validation', resourceClass: 'compilation', component: 'apps/ui', entry: 'pnpm run test:unit',
    projects: ['.'], compilerTestSuite: true };
  const typecheck = { className: 'compilation', resourceClass: 'compilation', component: 'packages/plugins/opencode',
    entry: 'pnpm run typecheck', projects: ['.'] };
  const run = async identity => {
    const slot = await (await acquire(root, 2 * gib, t, identity)).admit();
    await slot.report({ kind: 'slot-completed', status: 0 });
    await slot.release();
    while ((await requestAdmissionSample(root)).activeCount) await new Promise(resolve => setImmediate(resolve));
  };
  const floor = async identity => (await requestAdmissionSample(root, { kind: 'sample',
    identity: { ...identity, floorKiB: 2 * gib } })).identityFloorKiB;
  await run(suite);
  assert.equal(await floor(suite), 23.5 * gib);
  assert.equal(await floor(typecheck), 2 * gib, 'the suite peak is not a compilation class peak');
  peakKiB = 6 * gib;
  await run(typecheck);
  assert.equal(await floor(typecheck), 6 * gib);
  assert.equal(await floor(suite), 23.5 * gib, 'a typecheck cannot shrink the suite');
});

test('a measured command books its own peak while a cold command keeps the class peak', linux, async t => {
  // nl3 2026-12-24: CLI builds (17 GiB) set compilation-cli's class peak, so
  // every CLI typecheck (7-10 GiB) booked 17.3 GiB and four of them held 40 GiB.
  const gib = 1024 * 1024;
  let peakKiB = 17 * gib;
  const { root } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB: 96 * gib, totalMemoryKiB: 128 * gib }),
    readSlotMemoryPeakBytes: () => peakKiB * 1024,
  });
  const identity = { className: 'validation', resourceClass: 'compilation-cli', component: 'apps/cli', projects: ['.'] };
  const build = { ...identity, entry: 'pnpm --filter @happier-dev/cli run build' };
  const typecheck = { ...identity, entry: 'pnpm typecheck' };
  const run = async item => {
    const slot = await (await acquire(root, 2 * gib, t, item)).admit();
    await slot.report({ kind: 'slot-completed', status: 1 });
    await slot.release();
    while ((await requestAdmissionSample(root)).activeCount) await new Promise(resolve => setImmediate(resolve));
    return slot.reserved.floorKiB;
  };
  const floor = async item => (await requestAdmissionSample(root, { kind: 'sample',
    identity: { ...item, floorKiB: 2 * gib } })).identityFloorKiB;
  await run(build);
  peakKiB = 7 * gib;
  assert.equal(await run(typecheck), 17 * gib, 'an unmeasured command books the class peak');
  assert.equal(await floor(typecheck), 7 * gib);
  assert.equal(await floor(build), 17 * gib, 'a typecheck cannot shrink the build');
  assert.equal(await floor({ ...identity, entry: 'pnpm run build:declarations' }), 17 * gib);
});

test('full coherence sizes the admitted project set independently of smaller comparisons', linux, async t => {
  const gib = 1024 * 1024;
  let peakKiB = 15507496;
  const { root } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB: 96 * gib, totalMemoryKiB: 128 * gib }),
    readSlotMemoryPeakBytes: () => peakKiB * 1024,
  });
  const small = ['apps/cli', 'apps/server'];
  const large = [...small, 'apps/ui', 'packages/plugin-sdk', 'packages/plugins/design', 'packages/protocol'];
  const identity = { className: 'compilation', resourceClass: 'gate-type-coherence',
    component: '.', entry: 'node checkCommitTypeCoherence.mjs' };
  const complete = async projects => {
    const slot = await (await acquire(root, 36 * gib, t, { ...identity, projects })).admit();
    await slot.report({ kind: 'slot-completed', status: 0 });
    await slot.release();
    while ((await requestAdmissionSample(root)).activeCount) await new Promise(resolve => setImmediate(resolve));
    return slot.reserved.floorKiB;
  };
  await complete(small);
  peakKiB = 32749384;
  assert.equal(await complete(large), 36 * gib, 'the two-project peak cannot size six projects');
  assert.equal(await complete([...large].reverse()), peakKiB);
  const sample = await requestAdmissionSample(root, { kind: 'sample', identity: { ...identity, projects: small, floorKiB: 36 * gib } });
  assert.equal(sample.identityFloorKiB, 15507496);
});

test('a scoped coherence peak cannot shrink a full comparison or its independent measurement', linux, async t => {
  const gib = 1024 * 1024;
  const { root } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB: 96 * gib, totalMemoryKiB: 128 * gib }),
    readSlotMemoryPeakBytes: () => 4 * gib * 1024,
  });
  const identity = { className: 'compilation', resourceClass: 'gate-type-coherence',
    component: '.', entry: 'node checkCommitTypeCoherence.mjs', projects: ['@scoped', 'apps/server'] };
  const first = await (await acquire(root, 36 * gib, t, identity)).admit();
  await first.report({ kind: 'slot-completed', status: 0 });
  await first.release();
  while ((await requestAdmissionSample(root)).activeCount) await new Promise(resolve => setImmediate(resolve));
  const probe = projects => requestAdmissionSample(root, { kind: 'sample', identity: { ...identity, projects, floorKiB: 36 * gib } });
  assert.equal((await probe(identity.projects)).identityFloorKiB, 4 * gib);
  assert.equal((await probe(['apps/server'])).identityFloorKiB, 36 * gib);
  const measured = await (await acquire(root, 56 * gib, t, { ...identity, projects: ['apps/server'],
    compilerMemoryMeasurement: true, noWait: true })).admit();
  assert.equal(measured.reserved.floorKiB, 56 * gib);
  await measured.release();
});

test('the live emergency level preserves an older turn without blocking fitting work during outside growth', linux, async t => {
  const clock = captureRecoveryClock(t);
  let hostAvailableMemoryKiB = emergencyKiB + 10;
  const { root } = await fixture(t, { readMemory: () => ({ availableMemoryKiB: 20, totalMemoryKiB: 50,
    hostAvailableMemoryKiB, hostTotalMemoryKiB: 100 * 1024 * 1024 }) });
  const older = await acquire(root, 11, t, { arrivedAt: Date.now() - headReservationDelayMs });
  const blocked = await requestAdmissionSample(root);
  assert.equal(blocked.activeCount, 0);
  assert.equal(blocked.head, null, 'draining jobs cannot release memory held outside the queue');
  assert.equal(blocked.unreservedMemoryKiB, 10);
  const fitting = await (await acquire(root, 10, t, { noWait: true })).admit();
  assert.equal((await (await acquire(root, 1, t, { noWait: true })).next()).reason, 'HSTACK_MEMORY_BUSY');
  await fitting.release();
  hostAvailableMemoryKiB = emergencyKiB + 11;
  await clock.tick();
  await (await older.admit()).release();
});

test('live emergency ignores the jobs slice ceiling and memory stalls and stops only on host exhaustion', linux, async t => {
  const jobs = `/sys/fs/cgroup/user.slice/user-${process.getuid()}.slice/user@${process.getuid()}.service/happier.slice/happier-jobs.slice`;
  const realRead = fs.readFileSync;
  const gib = 1024 * 1024;
  let hostAvailableKiB = 104 * gib;
  let jobsPressure = 0;
  t.mock.method(fs, 'readFileSync', (path, ...args) => {
    if (path === '/proc/meminfo') return `MemTotal: ${251 * gib} kB\nMemAvailable: ${hostAvailableKiB} kB\n`;
    if (path === '/proc/pressure/memory') return 'full avg10=49.00 avg60=49.00 avg300=49.00 total=9000\n';
    if (path === `${jobs}/memory.high`) return String(54 * gib * 1024);
    if (path === `${jobs}/memory.max`) return 'max';
    if (path === `${jobs}/memory.current`) return String(54 * gib * 1024);
    if (path === `${jobs}/memory.stat`) return 'inactive_file 0\n';
    if (path === `${jobs}/memory.pressure`) {
      if (jobsPressure === undefined) throw Object.assign(new Error('PSI unavailable'), { code: 'ENOENT' });
      return `full avg10=${jobsPressure} avg60=0.00 avg300=0.00 total=0\n`;
    }
    return realRead(path, ...args);
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const { root } = await fixture(t, { readMemory: admissionMemory.readLinuxAdmissionMemory,
    readHostMemory: admissionMemory.readLinuxHostMemory });
  const acquireOne = () => acquire(root, gib, t, { noWait: true });
  const expectBusy = async () => assert.equal((await (await acquireOne()).next()).reason, 'HSTACK_MEMORY_BUSY');

  await (await (await acquireOne()).admit()).release();
  // Owner 2026-12-21 (r277): live MemAvailable decides; a stall is not a budget.
  jobsPressure = 60;
  await (await (await acquireOne()).admit()).release();
  jobsPressure = undefined;
  await (await (await acquireOne()).admit()).release();
  jobsPressure = 0;
  hostAvailableKiB = emergencyKiB + gib - 1;
  await expectBusy();
  hostAvailableKiB = 104 * gib;
  await (await (await acquireOne()).admit()).release();
});

test('an ordinary reserved job rechecks the host before READY after outside growth', linux, async t => {
  const clock = captureRecoveryClock(t);
  let hostAvailableMemoryKiB = emergencyKiB + 10;
  const { root } = await fixture(t, { readMemory: () => ({ availableMemoryKiB: 20, totalMemoryKiB: 50,
    hostAvailableMemoryKiB, hostTotalMemoryKiB: 100 * 1024 * 1024 }) });
  const pending = await acquire(root, 10, t);
  const { admitted: released } = await pending.admit(() => {
    hostAvailableMemoryKiB = emergencyKiB + 9;
  }, 'capacity-wait');
  assert.equal(released.releasedReservation, true);
  const snapshot = await requestAdmissionSample(root, { kind: 'sample', includeQueue: true });
  assert.equal(snapshot.activeCount, 0);
  assert.equal(snapshot.headWait.check, 'memory-budget');
  assert.deepEqual(snapshot.queue.waiting.map(row => row.waitCheck), ['memory-budget']);
  hostAvailableMemoryKiB = emergencyKiB + 10;
  await clock.tick();
  await (await pending.admit()).release();
});

test('a no-wait READY refusal arms the memory watch after outside growth', linux, async t => {
  const clock = captureRecoveryClock(t);
  // The running holder has no resident reading, so its full growth is outstanding.
  const holderKiB = 16;
  let hostAvailableMemoryKiB = emergencyKiB + holderKiB + 20;
  const { root } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB: 60, totalMemoryKiB: 80,
      hostAvailableMemoryKiB, hostTotalMemoryKiB: 100 * 1024 * 1024 }),
  });
  const holder = await (await acquire(root, holderKiB, t, { pid: 23001 })).start();
  const watch = await request(root, { kind: 'watch', capacity: true });
  t.after(() => watch.socket.destroy());
  const { capacityWatchId } = await watch.next();
  const pending = await acquire(root, 10, t, { noWait: true, capacityWatchId, pid: 23002 });
  const { admitted } = await pending.admit(() => {
    hostAvailableMemoryKiB = emergencyKiB + holderKiB + 9;
  }, 'refused');
  assert.equal(admitted.reason, 'HSTACK_MEMORY_BUSY');
  assert.equal(admitted.capacityWatchArmed, true);
  assert.equal(admitted.capacityReason, 'memory');
  assert.equal((await requestAdmissionSample(root)).activeCount, 1);
  hostAvailableMemoryKiB = emergencyKiB + holderKiB + 21;
  await clock.tick();
  assert.equal((await watch.next()).capacityReason, 'memory');
  await holder.release();
});

test('broker shutdown finishes recording the final grant and its queue wait', async (t) => {
  const { root, broker } = await fixture(t);
  const enqueuedAt = Date.now() - 100;
  const client = await acquire(root, 1, t, { arrivedAt: enqueuedAt });
  const { admitted } = await client.admit();
  const path = join(root, 'dev-target-command-load-native', 'provenance.jsonl');
  await broker.close();
  const rows = await readFile(path, 'utf8');
  assert.ok(rows.trim(), 'broker grant must emit an execution provenance record');
  const record = JSON.parse(rows.trim());
  assert.equal(record.executionId, admitted.slotId);
  assert.equal(record.className, 'validation');
  assert.equal(record.enqueuedAt, enqueuedAt);
  assert.equal(record.admittedAt, admitted.admittedAt);
  assert.equal(record.waitMs, admitted.admittedAt - enqueuedAt);
});

async function observedCpuRequests(root, workerCounts, history = {}) {
  const className = 'validation';
  const requests = new Map();
  for (const cores of workerCounts) {
    const entry = `node observed-cpu-${cores}.mjs`;
    history[JSON.stringify([`cpu-millicores/${className}`, '.', entry, []])] = [Math.floor(cores * 1000 / 1.5)];
    requests.set(cores, { className, component: '.', entry, cpuCost: resolveColdAdmissionCpuCost(className) });
  }
  await writeFile(join(root, 'identity-kernel-peaks.json'), JSON.stringify(history));
  return requests;
}

async function fixture(t, { readMemory = () => ({ availableMemoryKiB: 100, totalMemoryKiB: 100 }), readHostMemory = readMemory, readProcesses = () => new Map(), admitDisk, checkDisk, cpuCores = 128, readCpuPressure, readIoFullPressure, readRotationalDisk, readHostLoad = () => 0, readSlotWorkingSetKiB = () => null, readSlotMemoryPeakBytes = () => null, readSlotOomKillCount = () => 0, readSlotCpuUsageUsec, scratchParent = process.env.HAPPIER_ADMISSION_BROKER_TEST_TMP ?? '/tmp' } = {}) {
  // Unix socket metadata needs a short pathname, independent of the command's
  // potentially deep workspace/custody TMPDIR. This remains a private root.
  const root = await mkdtemp(join(scratchParent, 'happier-broker-test-'));
  const sampleResources = ({ slots }) => readAdmissionMemorySample({ slots,
    readMemory, readProcesses });
  const broker = createAdmissionBroker({ root, oldLockPath: join(root, 'old-admission.lock'), sampleResources,
    readCpuCapacity: () => cpuCores, readCpuPressure, readIoFullPressure, readRotationalDisk, readHostLoad, readHostMemory, readSlotWorkingSetKiB, readSlotMemoryPeakBytes, readSlotOomKillCount, readSlotCpuUsageUsec,
    ...(admitDisk ? { admitDisk } : {}), ...(checkDisk ? { checkDisk } : {}) });
  await broker.start();
  t.after(async () => { await broker.close(); await rm(root, { recursive: true, force: true }); });
  // A successor must observe the same simulated host at offer and READY.
  return { root, broker, memoryReaders: { sampleResources, readHostMemory, readHostLoad } };
}

// Nearest-rank p95 of 63,482 successful targeted-validation wrapper durations.
const headReservationDelayMs = 1_344_000;

for (const starvation of [false, true]) test(`capped head reservation ${starvation ? 'prevents starvation under sustained small traffic' : 'holds capacity immediately while a fitting head waits'}`, linux, async t => {
  // P03 ORCH 2026-12-10 14:01 UTC: superseded Nov-2026 pre-bound backfill-past-head
  // behavior; once a fitting head waits, new smaller admissions hold immediately.
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const { root } = await fixture(t);
  const holder = await (await acquire(root, 70, t)).admit();
  const head = await acquire(root, 38, t, { arrivedAt: now });
  const sample = () => requestAdmissionSample(root);
  if (!starvation) {
    const before = await sample();
    assert.equal(before.unreservedMemoryKiB, 0, 'the fitting head holds free capacity immediately');
    assert.equal(before.head.reservationActive, true);
    assert.equal(before.head.reservationKiB, 38);
    const blocked = await acquire(root, 5, t, { noWait: true });
    assert.equal((await blocked.next()).reason, 'HSTACK_MEMORY_BUSY');
    await holder.release();
    await head.admit();
    return;
  }
  for (let i = 0; i < 6; i++) {
    const follower = await acquire(root, 5, t, { noWait: true });
    assert.equal((await follower.next()).reason, 'HSTACK_MEMORY_BUSY', 'followers cannot consume capacity while head waits');
  }
  await holder.release();
  await head.admit();
  assert.equal((await sample()).waitingCount, 0, 'the head starts despite sustained smaller demand');
});

test('head pledges survive older waiter achievable-memory flips', linux, async t => {
  // P03 ORCH 2026-12-10 14:01 UTC: whichever fitting waiter is head holds its
  // full floor immediately rather than letting small jobs backfill spare memory.
  const clock = captureRecoveryClock(t);
  const gib = 1024 * 1024;
  let availableMemoryKiB = 100 * gib;
  const { root } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB, totalMemoryKiB: 120 * gib }),
  });
  await (await acquire(root, 40 * gib, t)).admit();
  const small = [];
  for (let i = 0; i < 12; i++) small.push(await (await acquire(root, 5 * gib, t)).admit());
  const arrivedAt = Date.now() - headReservationDelayMs;
  const older = await acquire(root, 110 * gib, t, { arrivedAt: arrivedAt - 1 });
  const head = await acquire(root, 38 * gib, t, { arrivedAt });
  await small[0].release();
  assert.equal((await requestAdmissionSample(root)).head.reservationKiB, 38 * gib);

  availableMemoryKiB = 120 * gib;
  await clock.tick();
  assert.equal((await requestAdmissionSample(root)).head.minimumFloorKiB, 110 * gib);
  await small[1].release();
  assert.equal((await requestAdmissionSample(root)).head.reservationKiB, 110 * gib);
  availableMemoryKiB = 100 * gib;
  await clock.tick();
  const returned = await requestAdmissionSample(root);
  assert.equal(returned.head.minimumFloorKiB, 38 * gib);
  assert.equal(returned.head.reservationKiB, 38 * gib, 'the younger head resumes holding its floor after the flip');
  availableMemoryKiB = 120 * gib;
  await clock.tick();
  assert.equal((await requestAdmissionSample(root)).head.reservationKiB, 110 * gib, 'the older head holds its floor when achievable');
  availableMemoryKiB = 100 * gib;
  await clock.tick();
  for (let i = 2; i < 8; i++) {
    const follower = await acquire(root, 5 * gib, t, { noWait: true });
    assert.equal((await follower.next()).reason, 'HSTACK_MEMORY_BUSY');
    await small[i].release();
  }
  await head.admit();
  assert.equal((await requestAdmissionSample(root)).waitingCount, 1, 'the younger head starts after enough 5 GiB releases; the older request keeps its place');
  older.socket.destroy();
});

// Systemic 18:47Z: the shared runtime producer and the blocking commit compiler
// unblock every lane, so they are served before ordinary waiters (the producer
// first). The broker derives this from the admitted command identity; a caller
// flag grants nothing.
const priorityIdentity = (root, kind) => ({
  ordinary: { className: 'compilation', component: '.', entry: 'node scripts/build.mjs' },
  commit: { className: 'compilation', component: '.', entry: `node ${root}/scripts/workspaces/checkCommitTypeCoherence.mjs` },
  producer: { className: 'source-bundle', component: '.', entry: `node ${root}/apps/stack/scripts/build/build_source_runtime.mjs` },
  reload: { className: 'source-reload', component: '.', entry: 'node inline-preparation' },
  claimed: { className: 'compilation', component: '.', entry: `node ${root}/scripts/run-tests.mjs`, headPriority: true },
  // P03 rolling HEAD typecheck: admitted from its warm worktree, outside the repository.
  // The shared web export every QA browser consumes (repo-dev producer, 2026-11-16).
  export: { className: 'source-web-export', component: '.', entry: `node ${root}/apps/stack/scripts/build/build_source_web_ui.mjs` },
  // Systemic 2026-11-16 21:15Z: a stack's Expo dev-startup web UI build runs the same producer
  // script as class validation; every borrowed-UI lane waits on it, so it ranks as a producer.
  devUi: { className: 'validation', component: '.', entry: `node ${root}/apps/stack/scripts/build/build_source_web_ui.mjs` },
  rolling: { className: 'compilation', component: '../../cache/commit-typecheck/wt',
    entry: `node ${root}/scripts/workspaces/commitPackageTypecheck.mjs` },
  // P03-GATE-TC: the commit gate's typecheck delta, admitted on a worker from its lane worktree.
  gate: { className: 'compilation', component: '../../cache/commit-typecheck-worker/slug/lane-gate/worktree',
    entry: `node ${root}/scripts/workspaces/commitGateTypecheck.mjs` },
  // Owner ruling 2026-11-16: a focused test run (class named by the command policy).
  focused: { className: 'validation', resourceClass: 'focused-validation-ui', component: 'apps/ui', entry: 'pnpm exec vitest' },
  // P03 ORCH 2026-11-17: a native-custody preparation is a step of the run it prepares
  // (a routed focused CLI test), so it is admitted at that run's rank, not as a class rank.
  preparation: { className: 'package-dist', resourceClass: 'native-custody', preparesClass: 'focused-validation-cli',
    component: 'packages/iroh-native', entry: 'cargo build' },
  ordinaryPreparation: { className: 'package-dist', resourceClass: 'native-custody', preparesClass: 'validation',
    component: 'packages/iroh-native', entry: 'cargo build' },
  claimedPreparation: { className: 'compilation', preparesClass: 'focused-validation-cli', component: '.', entry: 'node scripts/build.mjs' },
})[kind];
// Use GiB-sized fixtures so the modeled web export remains a viable producer
// when testing priority separately from capacity.
const priorityMemory = units => units * 256 * 1024;
async function priorityFixture(t) {
  const memory = { availableMemoryKiB: priorityMemory(100), totalMemoryKiB: priorityMemory(100) };
  const result = await fixture(t, { readMemory: () => memory });
  const { className, component, entry } = priorityIdentity(result.root, 'export');
  const key = JSON.stringify([className, component, entry, []]);
  await writeFile(join(result.root, 'identity-kernel-peaks.json'), JSON.stringify({ [key]: [priorityMemory(60)] }));
  return result;
}

for (const [scenario, earlier, later, laterFirst] of [
  ['commit compiler before an earlier ordinary job', 'ordinary', 'commit', true],
  ['rolling HEAD typecheck before an earlier ordinary job', 'ordinary', 'rolling', true],
  ['commit gate typecheck before an earlier focused test run', 'focused', 'gate', true],
  ['commit gate typecheck before an earlier rolling HEAD typecheck', 'rolling', 'gate', true],
  ['shared web export before an earlier commit compiler', 'commit', 'export', true],
  ['dev-startup web UI build before an earlier commit compiler', 'commit', 'devUi', true],
  ['reload preparation before an earlier ordinary job', 'ordinary', 'reload', true],
  ['reload preparation before an earlier focused test run', 'focused', 'reload', true],
  ['reload preparation before an earlier commit compiler', 'commit', 'reload', true],
  ['runtime producer before an earlier ordinary job', 'ordinary', 'producer', true],
  ['runtime producer before an earlier commit compiler', 'commit', 'producer', true],
  ['an ordinary caller cannot claim priority', 'ordinary', 'claimed', false],
  ['focused test run before an earlier commit compiler', 'commit', 'focused', true],
  ['runtime producer before an earlier focused test run', 'focused', 'producer', true],
  ['native-custody preparation of a focused run before an earlier commit compiler', 'commit', 'preparation', true],
  ['native-custody preparation of an ordinary run stays ordinary', 'ordinary', 'ordinaryPreparation', false],
  ['only a preparation class takes the rank of the run it prepares', 'ordinary', 'claimedPreparation', false],
]) {
  test(`head priority: ${scenario}`, linux, async t => {
    const { root } = await priorityFixture(t);
    const large = await (await acquire(root, priorityMemory(70), t)).admit();
    const small = await (await acquire(root, priorityMemory(30), t)).admit();
    const first = await acquire(root, priorityMemory(60), t, priorityIdentity(root, earlier));
    const second = await acquire(root, priorityMemory(60), t, priorityIdentity(root, later));
    const pledging = laterFirst || earlier !== 'ordinary';
    await small.release();
    const pledged = await requestAdmissionSample(root);
    assert.equal(pledged.head.headPriority > 0, pledging, 'the sample names a priority head');
    // P03 ORCH 2026-12-10 14:01 UTC: every fitting waiting head holds its full floor immediately.
    assert.equal(pledged.head.reservationActive, true, 'a fitting waiting head holds capacity at once');
    assert.equal(pledged.head.reservationKiB, priorityMemory(60), 'a fitting waiting head holds its whole floor');
    assert.equal(pledged.waitingCount, 2, 'floors still apply: neither 60-unit waiter starts in 30 free units');
    const follower = await acquire(root, priorityMemory(5), t, { noWait: true });
    assert.equal((await follower.next()).reason, 'HSTACK_MEMORY_BUSY', 'smaller backfills cannot slip past a waiting head');
    await large.release();
    const [admittedFirst, waiting] = laterFirst ? [second, first] : [first, second];
    const started = await admittedFirst.admit();
    assert.equal((await requestAdmissionSample(root)).waitingCount, 1, 'only one 60-unit job fits; the other keeps waiting');
    await started.release();
    await waiting.admit();
  });
}

test('head priority: the rolling HEAD typecheck and focused test runs share a rank and are served in arrival order', linux, async t => {
  // P03 ORCH 2026-11-17: at rank 1 the rolling typecheck slid behind every later
  // focused run (rank 1.5) while 49 waited; at an equal rank arrival decides, so it cannot starve.
  const { root } = await fixture(t);
  const holder = await (await acquire(root, 100, t)).admit();
  const rolling = await acquire(root, 60, t, priorityIdentity(root, 'rolling'));
  const focused = await acquire(root, 60, t, priorityIdentity(root, 'focused'));
  const sample = await requestAdmissionSample(root);
  assert.equal(sample.head.className, 'compilation', 'the earlier rolling typecheck heads the queue');
  await holder.release();
  const started = await rolling.admit();
  await started.release();
  await focused.admit();
});

test('worktree focus publishes the same next turn on a confirmed grant and its placement watch until aged service', linux, async t => {
  const { root } = await priorityFixture(t);
  const watch = await request(root, { kind: 'watch', capacity: true, placement: true });
  t.after(() => watch.socket.destroy());
  const baseline = await watch.next();
  assert.equal(baseline.nextServiceClass, 'focused');
  assert.equal(baseline.placement.nextServiceClass, 'focused');
  const { capacityWatchId } = baseline;
  const offer = options => acquire(root, priorityMemory(60), t, {
    ...priorityIdentity(root, 'focused'), noWait: true, capacityWatchId, ...options,
  });
  const focused = await (await offer({ focusedWorktree: true })).admit(async () => {
    const pending = await watch.next();
    assert.equal(pending.placement.nextServiceClass, 'focused');
  });
  const edge = await watch.next();
  assert.equal(edge.placement.nextServiceClass, 'aged');
  assert.equal(focused.admitted.nextServiceClass, 'aged');
  assert.ok(edge.capacityWatchSequence > baseline.capacityWatchSequence);
  assert.equal(focused.admitted.capacityWatchSequence, edge.capacityWatchSequence);
  assert.equal((await (await offer({})).next()).kind, 'refused');
  await focused.release();
  const other = await (await offer({})).admit();
  assert.equal(other.admitted.nextServiceClass, 'aged');
  await other.release();
  const aged = await (await offer({ arrivedAt: Date.now() - 2 * headReservationDelayMs })).admit();
  assert.equal(aged.admitted.nextServiceClass, 'focused');
  assert.ok(aged.admitted.capacityWatchSequence > edge.capacityWatchSequence);
  await aged.release();
});

test('worktree focus takes the first fitting grant and alternates with an aged watch across controllers', linux, async t => {
  const { root } = await priorityFixture(t);
  const holder = await (await acquire(root, priorityMemory(100), t)).admit();
  const watch = await request(root, { kind: 'watch', capacity: true });
  t.after(() => watch.socket.destroy());
  const { capacityWatchId } = await watch.next();
  const now = Date.now();
  const exact = () => acquire(root, priorityMemory(60), t, {
    ...priorityIdentity(root, 'focused'), arrivedAt: now - 2 * headReservationDelayMs,
    noWait: true, capacityWatchId, capacityHeadId: 'old', capacityOfferId: 'old',
  });
  assert.equal((await (await exact()).next()).capacityHeadHeld, true);
  const pending = new Map();
  for (const [name, arrivedAt] of [['new', now], ['first', now - 1]]) {
    const client = await acquire(root, priorityMemory(60), t, {
      ...priorityIdentity(root, 'focused'), focusedWorktree: true, arrivedAt,
      resourceClass: name === 'first' ? 'validation' : 'focused-validation',
    });
    pending.set(name, client.admit().then(slot => ({ name, slot })));
  }
  pending.set('aged', watch.next().then(edge => ({ name: 'aged', edge })));
  assert.equal((await requestAdmissionSample(root)).waitingCount, 3);
  await holder.release();
  for (const expected of ['first', 'aged', 'new']) {
    const { name, slot, edge } = await Promise.race(pending.values());
    assert.equal(name, expected);
    pending.delete(name);
    if (edge) {
      assert.deepEqual(edge.capacityOfferIds, ['old']);
      await (await (await exact()).admit()).release();
    } else await slot.release();
  }
});

test('worktree focus on a nominated watch respects queue-first, then keeps its ready turn through reacquisition', linux, async t => {
  const { root } = await priorityFixture(t);
  const holder = await (await acquire(root, priorityMemory(100), t)).admit();
  const watch = await request(root, { kind: 'watch', capacity: true });
  t.after(() => watch.socket.destroy());
  const { capacityWatchId } = await watch.next();
  const now = Date.now();
  const offer = (id, arrivedAt, focusedWorktree) => acquire(root, priorityMemory(60), t, {
    ...priorityIdentity(root, 'focused'), arrivedAt, focusedWorktree, noWait: true,
    capacityWatchId, capacityHeadId: id, capacityOfferId: id,
  });
  const exact = () => offer('old', now - 2 * headReservationDelayMs);
  const focused = () => offer('focused', now, true);
  for (const submit of [exact, focused]) assert.equal((await (await submit()).next()).capacityHeadHeld, true);
  const first = await acquire(root, priorityMemory(60), t, { queueFirst: true });
  const edge = watch.next();
  await holder.release();
  const slot = await first.admit();
  await slot.release();
  assert.deepEqual((await edge).capacityOfferIds, ['focused']);
  assert.equal((await requestAdmissionSample(root)).activeCount, 0);
  const delayed = await acquire(root, priorityMemory(60), t, {
    ...priorityIdentity(root, 'focused'), focusedWorktree: true, arrivedAt: now - 1,
  });
  await (await (await focused()).admit()).release();
  assert.deepEqual((await watch.next()).capacityOfferIds, ['old']);
  await (await (await exact()).admit()).release();
  await (await delayed.admit()).release();
});

test('worktree focus skips a larger non-fitting request without reserving the smaller job’s capacity', linux, async t => {
  const { root } = await priorityFixture(t);
  const holder = await (await acquire(root, priorityMemory(40), t)).admit();
  const gate = await (await acquire(root, priorityMemory(60), t)).admit();
  const now = Date.now();
  const pending = new Map();
  for (const [name, units, arrivedAt, focusedWorktree] of [
    ['legacy', 60, now - 3, undefined], ['large', 80, now - 2, true], ['small', 60, now - 1, true],
  ]) {
    const client = await acquire(root, priorityMemory(units), t, {
      ...priorityIdentity(root, 'focused'), focusedWorktree, arrivedAt,
    });
    pending.set(name, client.admit().then(slot => ({ name, slot })));
  }
  assert.equal((await requestAdmissionSample(root)).waitingCount, 3);
  await gate.release();
  for (const expected of ['small', 'legacy', 'large']) {
    const { name, slot } = await Promise.race(pending.values());
    assert.equal(name, expected);
    pending.delete(name);
    await slot.release();
    if (name === 'legacy') await holder.release();
  }
});

test('worktree focus cannot displace an aged watch between its ready edge and reacquisition', linux, async t => {
  const { root } = await priorityFixture(t);
  const holder = await (await acquire(root, priorityMemory(100), t)).admit();
  const watch = await request(root, { kind: 'watch', capacity: true });
  t.after(() => watch.socket.destroy());
  const { capacityWatchId } = await watch.next();
  const arrivedAt = Date.now() - 2 * headReservationDelayMs;
  const exact = () => acquire(root, priorityMemory(60), t, {
    ...priorityIdentity(root, 'focused'), arrivedAt, noWait: true, capacityWatchId, capacityHeadId: 'old',
  });
  assert.equal((await (await exact()).next()).capacityHeadHeld, true);
  await holder.release();
  assert.equal((await watch.next()).capacityChanged, true);
  const later = await acquire(root, priorityMemory(60), t, { ...priorityIdentity(root, 'focused'), focusedWorktree: true });
  const granted = await (await exact()).admit();
  await granted.release();
  await (await later.admit()).release();
});

test('worktree focus placement and a real no-wait grant agree while a larger aged test waits', linux, async t => {
  const { root } = await fixture(t, { cpuCores: 4, readCpuPressure: () => 0 });
  const held = await (await acquire(root, 65, t, { cpuCost: 2 })).admit();
  const old = await acquire(root, 80, t, { ...priorityIdentity(root, 'focused'), cpuCost: 1,
    arrivedAt: Date.now() - 2 * headReservationDelayMs });
  const identity = { resourceClass: 'focused-validation', component: '.', entry: 'vitest',
    projects: ['.'], floorKiB: 30, autoHostMemoryFloorKiB: 0 };
  const probe = focusedWorktree => requestAdmissionSample(root, { kind: 'sample', identity: { ...identity, focusedWorktree } });
  assert.equal((await probe(undefined)).placementFit, 'waiting');
  assert.equal((await probe(true)).placementFit, 'ready');
  const offer = options => acquire(root, 30, t, { ...identity, cpuCost: 1, focusedWorktree: true, noWait: true, ...options });
  const hungry = await offer({ cpuCost: 3, resourceClass: 'validation' });
  assert.equal((await hungry.next()).kind, 'refused');
  const started = await (await offer()).admit();
  await started.release();
  assert.equal((await probe(true)).placementFit, 'waiting', 'an aged waiter gets its protected turn');
  await held.release();
  await (await old.admit()).release();
});

test('worktree focus with no disk space leaves an independent fitting worktree ahead of an aged waiter', linux, async t => {
  const minimumFreeBytes = 20_000_000_000;
  const inspectDisk = request => inspectWorkerDiskBudget({ ...request, commandClass: request.className,
    observeFilesystem: path => ({ device: basename(path), totalBytes: 40_000_000_000,
      availableBytes: basename(path) === 'full' ? minimumFreeBytes : 40_000_000_000 }),
  });
  const { root } = await fixture(t, { admitDisk: inspectDisk, checkDisk: inspectDisk, readCpuPressure: () => 0 });
  const full = join(root, 'full');
  await mkdir(full);
  const holder = await (await acquire(root, 100, t)).admit();
  const now = Date.now();
  const pending = new Map();
  for (const [name, arrivedAt, focusedWorktree, repoDir] of [
    ['aged', now - 2 * headReservationDelayMs, undefined, root], ['blocked', now - 1, true, full], ['fitting', now, true, root],
  ]) {
    const client = await acquire(root, 60, t, {
      ...priorityIdentity(root, 'focused'), cpuCost: 1, focusedWorktree, arrivedAt, repoDir, minimumFreeBytes,
    });
    if (name !== 'blocked') pending.set(name, client.admit().then(slot => ({ name, slot })));
  }
  assert.equal((await requestAdmissionSample(root)).waitingCount, 3);
  await holder.release();
  for (const expected of ['fitting', 'aged']) {
    const { name, slot } = await Promise.race(pending.values());
    assert.equal(name, expected);
    pending.delete(name);
    await slot.release();
  }
});

test('a focused exact refusal gets one ready edge between aged grants and must reacquire', linux, async t => {
  const { root } = await priorityFixture(t);
  const holder = await (await acquire(root, priorityMemory(100), t)).admit();
  const watch = await request(root, { kind: 'watch', capacity: true });
  t.after(() => watch.socket.destroy());
  const { capacityWatchId } = await watch.next();
  const aged = Date.now() - 2 * headReservationDelayMs;
  const offer = (id, arrivedAt, kind) => acquire(root, priorityMemory(60), t, {
    ...priorityIdentity(root, kind), arrivedAt, noWait: true, capacityWatchId,
    capacityHeadId: id, capacityOfferId: id,
  });
  const old = () => offer('old', aged, 'ordinary');
  const next = () => offer('next', aged + 1, 'ordinary');
  const now = Date.now();
  const fresh = () => offer('fresh', now, 'focused');
  for (const submit of [old, next, fresh]) assert.equal((await (await submit()).next()).capacityHeadHeld, true);
  await holder.release();
  for (const [id, submit] of [['old', old], ['fresh', fresh], ['next', next]]) {
    assert.deepEqual((await watch.next()).capacityOfferIds, [id]);
    assert.equal((await requestAdmissionSample(root)).activeCount, 0);
    await (await (await submit()).admit()).release();
  }
});

test('a focused turn leaves an aged grant available when the test cannot fit', linux, async t => {
  const { root } = await priorityFixture(t);
  const holder = await (await acquire(root, priorityMemory(40), t, { cpuCost: 1 })).admit();
  const first = await (await acquire(root, priorityMemory(60), t, {
    arrivedAt: Date.now() - 2 * headReservationDelayMs, cpuCost: 1,
  })).admit();
  const old = await acquire(root, priorityMemory(60), t, {
    arrivedAt: Date.now() - headReservationDelayMs, cpuCost: 1,
  });
  const focused = await acquire(root, priorityMemory(80), t, priorityIdentity(root, 'focused'));
  assert.equal((await requestAdmissionSample(root)).waitingCount, 2);
  await first.release();
  await (await old.admit()).release();
  await holder.release();
  await (await focused.admit()).release();
});

test('a sustained overdue backlog alternates with fresh focused work after queue-first preparation', linux, async t => {
  const { root } = await priorityFixture(t);
  const holder = await (await acquire(root, priorityMemory(100), t)).admit();
  const aged = Date.now() - headReservationDelayMs - 100;
  const pending = new Map();
  for (const [name, kind, extra] of [
    ['old1', 'ordinary', { arrivedAt: aged }],
    ['old2', 'ordinary', { arrivedAt: aged + 1 }],
    ['old3', 'ordinary', { arrivedAt: aged + 2 }],
    ['new1', 'focused', {}],
    ['new2', 'focused', {}],
    ['prep', 'preparation', { queueFirst: true }],
  ]) {
    const client = await acquire(root, priorityMemory(60), t, { ...priorityIdentity(root, kind), ...extra });
    pending.set(name, client.admit().then(slot => ({ name, slot })));
  }
  assert.equal((await requestAdmissionSample(root)).waitingCount, pending.size);
  await holder.release();
  for (const expected of ['prep', 'old1', 'new1', 'old2', 'new2', 'old3']) {
    const { name, slot } = await Promise.race(pending.values());
    pending.delete(name);
    await slot.release();
    assert.equal(name, expected);
  }
});

test('a waiter past the reservation bound heads the queue ahead of later priority waiters', linux, async t => {
  // nl1 2026-11-17: ranked arrivals (focused runs, producers) kept heading the queue,
  // so rank-0 package-dist and native-custody waiters sat 2.5 h behind them and never
  // reserved. Owner 2026-11-13: once a waiter has waited past the bound it gets a
  // guaranteed start; within the bound ranks still order the queue.
  const { root } = await priorityFixture(t);
  const holder = await (await acquire(root, priorityMemory(100), t)).admit();
  const overdue = await acquire(root, priorityMemory(60), t, { ...priorityIdentity(root, 'ordinary'), arrivedAt: Date.now() - headReservationDelayMs });
  const focused = await acquire(root, priorityMemory(60), t, priorityIdentity(root, 'focused'));
  // A relocatable producer (source bundles are host-bound and may use any pledge first).
  const producer = await acquire(root, priorityMemory(60), t, priorityIdentity(root, 'export'));
  const sample = await requestAdmissionSample(root);
  assert.equal(sample.head.headPriority, 0, 'the overdue ordinary waiter is the head');
  assert.equal(sample.head.reservationActive, true);
  await holder.release();
  const started = await overdue.admit();
  assert.equal((await requestAdmissionSample(root)).waitingCount, 2, 'later ranked waiters wait behind it');
  await started.release();
  const next = await producer.admit();
  await next.release();
  await focused.admit();
});

test('a newer QA reload cannot pass a waiter past the reservation bound', linux, async t => {
  const { root } = await fixture(t);
  const holder = await (await acquire(root, 100, t)).admit();
  const overdue = await acquire(root, 60, t, { ...priorityIdentity(root, 'ordinary'), arrivedAt: Date.now() - headReservationDelayMs });
  const reload = await acquire(root, 60, t, { className: 'validation', resourceClass: 'source-reload', component: '.', entry: 'node inline-preparation' });
  const sample = await requestAdmissionSample(root);
  assert.equal(sample.head.headPriority, 0, 'the overdue waiter heads the queue');
  assert.ok(sample.head.ageMs >= headReservationDelayMs);
  await holder.release();
  const started = await overdue.admit();
  await started.release();
  await reload.admit();
});

for (const reloadFirst of [true, false]) test(`an elapsed learned runtime leaves ${reloadFirst ? 'repo-dev reload' : 'ordinary producer rank'} ahead of ordinary validation`, linux, async t => {
  const { root } = await fixture(t);
  const history = JSON.stringify(['validation', '.', 'node prior-validation.mjs', []]);
  await writeFile(join(root, 'identity-durations.json'), JSON.stringify({ [history]: [1000] }));
  const holder = await (await acquire(root, 100, t)).admit();
  const aged = await acquire(root, 60, t, { arrivedAt: Date.now() - 2000 });
  const producer = await acquire(root, 60, t, { ...priorityIdentity(root, 'producer'),
    ...(reloadFirst ? { preparesClass: 'source-reload' } : {}) });
  const sample = await requestAdmissionSample(root);
  assert.equal(sample.head.className, 'source-bundle');
  await holder.release();
  const started = await producer.admit();
  assert.equal((await requestAdmissionSample(root)).waitingCount, 1, 'only one waiter fits in the released capacity');
  await started.release();
  await aged.admit();
});

test('a job past its own learned duration does not overtake one that is overdue for longer', linux, async t => {
  // nl3, 2026-12-12: a web export waited 97 minutes while each new small test passed its
  // short learned duration and went ahead of it.
  const { root } = await fixture(t);
  const history = JSON.stringify(['validation', '.', 'node prior-validation.mjs', []]);
  await writeFile(join(root, 'identity-durations.json'), JSON.stringify({ [history]: [1000] }));
  const holder = await (await acquire(root, 100, t)).admit();
  const longJob = await acquire(root, 60, t, { className: 'native-source-test', arrivedAt: Date.now() - headReservationDelayMs - 60_000 });
  const smallJob = await acquire(root, 60, t, { arrivedAt: Date.now() - 2000 });
  assert.equal((await requestAdmissionSample(root)).head.className, 'native-source-test');
  await holder.release();
  const started = await longJob.admit();
  await started.release();
  await smallJob.admit();
});

const sourceReloadPreparationEnv = { HAPPIER_ADMISSION_PREPARES_CLASS: 'source-reload' };

for (const standalonePosition of [null, 'first', 'between']) test(standalonePosition
  ? `the shared current-source server respects standalone publication preference (${standalonePosition})`
  : 'the shared current-source server starts next after a busy producer lock is released',
linux, async t => {
  const capacityKiB = standalonePosition ? 150 : 100;
  const { root, broker } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB: capacityKiB, totalMemoryKiB: capacityKiB }),
  });
  const path = join(root, 'build-producer.lock');
  const locks = [{ path, kind: 'workspace' }];
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const publishing = await tryWorkspaceBuildResources({ locks, env: {} });
  assert.equal(publishing.acquired, true);
  const order = [];
  const waiters = [];
  const stop = new AbortController();
  const producer = (name, floorKiB, env) => {
    now += 1;
    const job = runAdmittedTask({ root, repoDir: root, cacheBaseDir: root, ...priorityIdentity(root, 'producer'),
      floorKiB, env, locks, signal: stop.signal, readJobPeakKiB: () => null }, async admittedEnv => {
      order.push({ name, floorKiB: Number(admittedEnv.HAPPIER_HEAVYWEIGHT_ADMISSION_FLOOR_KIB) });
    });
    waiters.push(job);
  };
  const standalone = () => {
    now += 1;
    waiters.push(withWorkspaceBuildResources({ locks, env: {}, admittedResourceWait: true, signal: stop.signal }, () => {
      order.push({ name: 'standalone' });
    }));
  };
  const blocked = async (count, preferences) => {
    while (broker.status().waitingCount !== count || broker.status().activeCount
      || JSON.parse(observeWorkspaceBundleLockPriority(path)).length !== preferences) {
      t.signal.throwIfAborted();
      await new Promise(resolve => setImmediate(resolve));
    }
  };
  const offers = [];
  let releaseStarted = false;
  const nativeWrite = Socket.prototype.write;
  t.mock.method(Socket.prototype, 'write', function (chunk, ...args) {
    if (releaseStarted && typeof chunk === 'string' && chunk.startsWith('{')) {
      const frame = JSON.parse(chunk);
      if (frame.kind === 'reserved') offers.push(frame.floorKiB);
    }
    return nativeWrite.call(this, chunk, ...args);
  });
  try {
    if (standalonePosition === 'first') {
      standalone();
      await blocked(0, 1);
    }
    producer('identity', 75, {});
    await blocked(1, standalonePosition === 'first' ? 2 : 1);
    if (standalonePosition === 'between') {
      standalone();
      await blocked(1, 2);
    }
    producer('shared server', 60, sourceReloadPreparationEnv);
    await blocked(2, standalonePosition ? 3 : 2);
    assert.deepEqual(order, [], 'neither build preempts the current publication');
    releaseStarted = true;
    await publishing.release();
    await Promise.all(waiters);
    if (!standalonePosition) assert.equal(offers[0], 60, 'the broker offers the reload the first turn');
    const brokerOrder = [{ name: 'shared server', floorKiB: 60 }, { name: 'identity', floorKiB: 75 }];
    const independent = { name: 'standalone' };
    const expected = standalonePosition === 'first' ? [independent, ...brokerOrder]
      : standalonePosition === 'between' ? [...brokerOrder, independent] : brokerOrder;
    assert.deepEqual(order, expected);
  } finally {
    stop.abort();
    await Promise.allSettled(waiters);
    await publishing.release();
  }
});

for (const finishOffer of ['cancellation', 'ready']) test(
  `a pending publication offer keeps the producer turn until ${finishOffer} while other paths progress`, linux, async t => {
  const capacityKiB = 250;
  const { root, broker } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB: capacityKiB, totalMemoryKiB: capacityKiB }),
  });
  const locks = [{ path: join(root, 'build-producer.lock') }];
  const firstReloadPath = join(root, 'first-reload-alternative.lock');
  const otherAlternative = join(root, 'other-alternative.lock');
  const secondReloadPath = join(root, 'second-reload-alternative.lock');
  const publishing = await tryWorkspaceBuildResources({ locks, env: {} });
  assert.equal(publishing.acquired, true);
  const publishingAlternative = finishOffer === 'ready'
    ? await tryWorkspaceBuildResources({ locks: [{ path: firstReloadPath }], env: {} }) : undefined;
  const busyAlternative = finishOffer === 'ready'
    ? await tryWorkspaceBuildResources({ locks: [{ path: secondReloadPath }], env: {} }) : undefined;
  if (publishingAlternative) assert.equal(publishingAlternative.acquired, true);
  if (busyAlternative) assert.equal(busyAlternative.acquired, true);
  const order = [];
  const cancellation = new AbortController();
  const cleanup = new AbortController();
  const pendingOffer = Promise.withResolvers();
  const pendingReady = Promise.withResolvers();
  const firstStarted = Promise.withResolvers();
  const secondDecision = Promise.withResolvers();
  const releaseFirst = Promise.withResolvers();
  const clientFloors = new WeakMap();
  const competingOffers = new Map();
  const waiters = [];
  let releaseStarted = false;
  const nativeWrite = Socket.prototype.write;
  // Hold one outbound frame at the socket boundary while the real broker,
  // resource acquisitions and the other clients continue to run.
  t.mock.method(Socket.prototype, 'write', function (chunk, ...args) {
    if (typeof chunk === 'string' && chunk.startsWith('{')) {
      const frame = JSON.parse(chunk);
      if (frame.kind === 'acquire') clientFloors.set(this, frame.floorKiB);
      if (releaseStarted && frame.kind === 'reserved' && frame.floorKiB === 60) {
        pendingOffer.resolve(() => nativeWrite.call(this, chunk, ...args));
        return true;
      }
      if (releaseStarted && frame.kind === 'reserved' && (frame.floorKiB === 61 || frame.floorKiB === 75)
        && !competingOffers.has(frame.floorKiB)) {
        competingOffers.set(frame.floorKiB, Promise.withResolvers());
      }
      if (frame.floorKiB === 61 && (frame.kind === 'reserved' || frame.kind === 'queued')) secondDecision.resolve(frame.kind);
      if (frame.kind === 'ready' || frame.kind === 'resources-busy') {
        const floorKiB = clientFloors.get(this);
        if (finishOffer === 'ready' && frame.kind === 'ready' && floorKiB === 60) {
          pendingReady.resolve(() => nativeWrite.call(this, chunk, ...args));
          return true;
        }
        competingOffers.get(floorKiB)?.resolve({ floorKiB, result: frame.kind });
      }
    }
    return nativeWrite.call(this, chunk, ...args);
  });
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const producer = (name, floorKiB, options = {}, run) => {
    now += 1;
    const job = runAdmittedTask({ root, repoDir: root, cacheBaseDir: root, ...priorityIdentity(root, 'producer'),
      floorKiB, env: {}, locks, signal: cleanup.signal, readJobPeakKiB: () => null, ...options }, async env => {
      order.push(name);
      await run?.(env);
    });
    job.catch(error => competingOffers.get(floorKiB)?.resolve({ floorKiB, error }));
    waiters.push(job);
    return job;
  };
  const blocked = async count => {
    while (broker.status().waitingCount !== count || broker.status().activeCount
      || JSON.parse(observeWorkspaceBundleLockPriority(locks[0].path)).length !== count) {
      t.signal.throwIfAborted();
      await new Promise(setImmediate);
    }
  };
  try {
    const identity = producer('identity', 75);
    await blocked(1);
    const first = producer('first reload', 60, { env: sourceReloadPreparationEnv,
      signal: AbortSignal.any([cleanup.signal, cancellation.signal]),
      ...(finishOffer === 'ready' ? { locks: [{ path: firstReloadPath, alternativePaths: [locks[0].path] }] } : {}),
    }, env => {
      if (finishOffer === 'ready') {
        const leases = JSON.parse(env.HAPPIER_WORKSPACE_DIST_BUILD_LOCK_LEASES);
        assert.ok(leases.some(lease => callerHoldsWorkspaceBundleLock(firstReloadPath, lease)));
      }
      firstStarted.resolve();
      return releaseFirst.promise;
    });
    await blocked(2);
    let second;
    if (finishOffer === 'cancellation') {
      second = producer('second reload', 61, { env: sourceReloadPreparationEnv });
      await blocked(3);
    }
    releaseStarted = true;
    await publishing.release();
    const deliver = await pendingOffer.promise;
    await publishingAlternative?.release();
    let deliverReady;
    if (finishOffer === 'ready') {
      deliver();
      deliverReady = await pendingReady.promise;
    }
    const unrelatedFloorKiB = finishOffer === 'cancellation' ? 150 : 20;
    if (finishOffer === 'cancellation') {
      const { className: resourceClass, component, entry } = priorityIdentity(root, 'producer');
      const placement = await requestAdmissionSample(root, { kind: 'sample', identity: {
        resourceClass, component, entry, projects: [], floorKiB: unrelatedFloorKiB, autoHostMemoryFloorKiB: 0,
      } });
      assert.equal(placement.placementFit, 'ready', 'waiting producers on the held path consume no projected capacity');
    }
    await producer('unrelated', unrelatedFloorKiB, { locks: [{ path: join(root, 'unrelated.lock') }], noWait: true });
    await producer('alternative', 21, { locks: [{ path: locks[0].path, alternativePaths: [otherAlternative] }], noWait: true }, env => {
      const leases = JSON.parse(env.HAPPIER_WORKSPACE_DIST_BUILD_LOCK_LEASES);
      assert.ok(leases.some(lease => callerHoldsWorkspaceBundleLock(otherAlternative, lease)));
    });
    if (finishOffer === 'ready') {
      // The first reload has one real alternative and has withdrawn its
      // preference. Its broker turn is the only thing excluding the shared path.
      second = producer('second reload', 61, { env: sourceReloadPreparationEnv,
        locks: [{ path: locks[0].path, alternativePaths: [secondReloadPath] }],
      }, env => {
        const leases = JSON.parse(env.HAPPIER_WORKSPACE_DIST_BUILD_LOCK_LEASES);
        assert.ok(leases.some(lease => callerHoldsWorkspaceBundleLock(locks[0].path, lease)));
      });
      assert.equal(await secondDecision.promise, 'reserved');
    }
    await requestAdmissionSample(root);
    const competingDecisions = await Promise.all([...competingOffers.values()].map(offer => offer.promise));
    for (const decision of competingDecisions) if (decision.error) throw decision.error;
    // READY follows acquisition of every real workspace lock. A busy reply
    // establishes that the contender did not acquire the publication.
    assert.deepEqual(competingDecisions.filter(decision => decision.result === 'ready'), [],
      'another client acquired the publication while the first offer was pending');
    if (finishOffer === 'ready') {
      assert.deepEqual(competingDecisions, [{ floorKiB: 61, result: 'resources-busy' }]);
      // Wait until the broker has processed the busy frame. The first
      // reload is still the only provisional reservation.
      while (broker.status().activeCount !== 1) {
        t.signal.throwIfAborted();
        await new Promise(setImmediate);
      }
    }
    assert.deepEqual(order, ['unrelated', 'alternative'], 'another offer for this publication could consume the held turn');
    if (finishOffer === 'cancellation') {
      cancellation.abort(new Error('cancel delayed producer'));
      await assert.rejects(first, /cancel delayed producer/u);
      await Promise.all([identity, second]);
      assert.deepEqual(order, ['unrelated', 'alternative', 'second reload', 'identity']);
    } else {
      competingOffers.clear();
      deliverReady();
      await Promise.race([firstStarted.promise, first]);
      await requestAdmissionSample(root);
      assert.equal(competingOffers.keys().next().value, 61, 'READY must reconsider the waiting alternative before the older identity');
      await Promise.all([identity, second]);
      assert.deepEqual(order.filter(name => name !== 'first reload'), ['unrelated', 'alternative', 'second reload', 'identity']);
      releaseFirst.resolve();
      await first;
      assert.ok(order.includes('first reload'));
    }
  } finally {
    cleanup.abort();
    releaseFirst.resolve();
    await publishing.release();
    await publishingAlternative?.release();
    await busyAlternative?.release();
    await Promise.allSettled(waiters);
  }
});

test('a shared preparation step takes the highest rank among the runs waiting on it', linux, async t => {
  // P03 ORCH 2026-11-17: a package-dist build is a prerequisite of every run waiting
  // on its output, so a later focused run's request for the same build raises it.
  const { root } = await fixture(t);
  const holder = await (await acquire(root, 100, t)).admit();
  const locks = [{ path: join(root, 'protocol.lock') }];
  const step = preparesClass => ({ className: 'package-dist', resourceClass: 'package-dist', preparesClass, locks,
    component: 'packages/protocol', entry: 'node ensureWorkspacePackagesBuilt.mjs', projects: ['packages/protocol'] });
  const shared = await acquire(root, 60, t, step('validation'));
  const commit = await acquire(root, 60, t, priorityIdentity(root, 'commit'));
  const focused = await acquire(root, 60, t, step('focused-validation-cli'));
  const sample = await requestAdmissionSample(root);
  assert.equal(sample.head.className, 'package-dist', 'the earlier shared step heads the queue');
  assert.equal(sample.head.headPriority, 1.5, 'it is ranked by its highest-ranked waiting run');
  await holder.release();
  const started = await shared.admit();
  await started.release();
  const next = await focused.admit();
  await next.release();
  await commit.admit();
});

test('a CPU-blocked producer leaves only protected surplus for a queued follower', linux, async t => {
  const { root } = await fixture(t, { cpuCores: 1, readCpuPressure: () => 0 });
  const holder = await (await acquire(root, 10, t, { cpuCost: 1 })).admit();
  const producer = await acquire(root, 60, t, priorityIdentity(root, 'producer'));
  const follower = await acquire(root, 40, t, { cpuCost: 1 });
  const queued = await requestAdmissionSample(root, { kind: 'sample', includeQueue: true });
  assert.equal(queued.head.reservationKiB, 60);
  assert.deepEqual(queued.queue.waiting.map(row => row.waitCheck), ['cpu', 'protected-surplus']);
  await holder.release();
  await (await producer.admit()).release();
  await (await follower.admit()).release();
});

test('a producer-ranked head holds free capacity too: nothing backfills past it once it is next', linux, async t => {
  // Systemic 18:35Z: repo-dev's 18.5 GiB server bundle sat at position 1 while
  // smaller validation jobs were admitted into memory that was already free.
  const { root } = await fixture(t);
  const holder = await (await acquire(root, 50, t)).admit();
  const producer = await acquire(root, 60, t, priorityIdentity(root, 'producer'));
  const sample = await requestAdmissionSample(root);
  assert.equal(sample.head.headPriority, 2);
  assert.equal(sample.unreservedMemoryKiB, 0, 'the free 50 units are held for the producer');
  const small = await acquire(root, 10, t, { noWait: true });
  assert.equal((await small.next()).reason, 'HSTACK_MEMORY_BUSY', 'a small job cannot start past the producer');
  await holder.release();
  await producer.admit();
});

// P03 ORCH 2026-12-10 14:01 UTC: superseded Nov-2026 host-bound backfill-past-head
// behavior; a fitting waiting head holds new smaller admissions until granted.
for (const scenario of ['nl3 reload', 'head resumes', 'relocatable order', 'host-bound head']) {
  test(`host-bound pledge priority: ${scenario}`, linux, async t => {
    const gib = 1024 * 1024;
    let available = 100 * gib;
    const { root } = await fixture(t, { readMemory: () => ({ availableMemoryKiB: available, totalMemoryKiB: 100 * gib }) });
    const holder = await (await acquire(root, 79 * gib, t)).admit();
    const releasing = await (await acquire(root, 21 * gib, t)).admit();
    const head = await acquire(root, 38 * gib, t, {
      className: scenario === 'host-bound head' ? 'source-bundle' : 'compilation',
      arrivedAt: Date.now() - headReservationDelayMs,
    });
    await requestAdmissionSample(root);
    await releasing.release();
    const pledged = await requestAdmissionSample(root);
    assert.equal(pledged.head.reservationKiB, 38 * gib);
    const follower = await acquire(root, 12 * gib, t, { className: 'compilation', noWait: true });
    assert.equal((await follower.next()).reason, 'HSTACK_MEMORY_BUSY', 'relocatable backfills cannot spend the pledge');
    const reload = await acquire(root, 12 * gib, t, { className: 'source-bundle', noWait: true });
    assert.equal((await reload.next()).reason, 'HSTACK_MEMORY_BUSY', 'a smaller source-bundle cannot slip past a fitting waiting head');
    if (scenario === 'host-bound head' || scenario === 'nl3 reload') return;
    await acquire(root, 50 * gib, t, { className: 'source-bundle' });
    await requestAdmissionSample(root);
    let younger;
    if (scenario === 'relocatable order') younger = await acquire(root, 38 * gib, t, { className: 'compilation' });
    available = 38 * gib;
    await holder.release();
    const started = await head.admit();
    const after = await requestAdmissionSample(root);
    assert.equal(after.head?.className ?? null, younger ? 'compilation' : null);
    assert.equal(after.waitingCount, younger ? 2 : 1, 'a reload that cannot fit does not delay the head');
    if (younger) {
      assert.equal(after.waitingCount, 2, 'the younger relocatable job and oversized reload still wait behind the head');
      await started.release();
      const second = await younger.admit();
      assert.equal(second.admitted.kind, 'admitted');
    }
    await started.release();
  });
}

for (const resource of ['memory', 'CPU']) test(`${resource} backfills current free capacity only within a projected window and pledges later releases to the head`, linux, async t => {
  const reservations = [];
  const positions = [];
  let heldCpuCores;
  const nativeWrite = Socket.prototype.write;
  t.mock.method(Socket.prototype, 'write', function (chunk, ...args) {
    if (typeof chunk === 'string' && chunk.startsWith('{')) {
      const response = JSON.parse(chunk);
      if (response.kind === 'reserved') reservations.push(response.slotAddress);
      if (response.kind === 'queued') positions.push(response.queuePosition);
      if (response.kind === 'held') heldCpuCores = response.cpuCores;
    }
    return nativeWrite.call(this, chunk, ...args);
  });
  const gibKiB = 1024 * 1024;
  const memory = resource === 'memory';
  const { root } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB: 20 * gibKiB, totalMemoryKiB: 20 * gibKiB }), cpuCores: 20,
  });
  const requests = memory ? null : await observedCpuRequests(root, [2, 5, 10, 17]);
  const job = (units, extra = {}) => acquire(root, memory ? units * gibKiB : 1, t,
    { ...(requests?.get(units) ?? { cpuCost: 'host' }), ...extra });
  const barrier = async () => {
    const client = await request(root, { kind: 'sample' });
    const value = await client.next(); client.socket.destroy(); return value;
  };
  // Only a measured window permits backfill behind an overdue CPU head.
  const timing = p99DurationMs => memory ? {} : { durationClass: 'validation', p99DurationMs };
  const held = await (await job(10, timing(60_000))).admit();
  const head = await job(17, { arrivedAt: Date.now() - headReservationDelayMs });
  const followers = [];
  for (let id = 0; id < 3; id++) followers.push({ id, client: await job(2, timing(1_000)) });
  const initial = await barrier();
  if (memory) {
    // P03 ORCH 2026-12-10 14:01 UTC: a fitting memory-waiting head holds all new
    // smaller admissions on the host until the head is granted.
    assert.equal(initial.activeCount, 1, 'smaller jobs must hold while the memory head waits');
    assert.equal(initial.waitingCount, 4);
    assert.equal(initial.head.reservationKiB, 17 * gibKiB);
    assert.equal(initial.unreservedMemoryKiB, 0);
    const check = await request(root, { kind: 'check', floorKiB: 2 * gibKiB, className: 'compilation', cpuCost: 'host' });
    assert.equal((await check.next()).kind, 'refused', 'read-only checks honor the head hold'); check.socket.destroy();
    await held.release();
    const runningHead = await head.admit();
    // 20 - 17 = 3 GiB left after head is granted, so follower 0 (2 GiB) starts
    // right behind head while followers 1 and 2 wait for head to release.
    assert.equal((await barrier()).waitingCount, 2, 'head runs first and only remaining spare memory serves follower 0');
    await runningHead.release();
    const small = [];
    for (const { client } of followers) small.push(await client.admit());
    const admittedIds = reservations.slice(2).map(address => followers[small.findIndex(slot => slot.slotAddress === address)].id);
    assert.deepEqual(admittedIds, [0, 1, 2], 'queued smaller jobs preserve arrival order after the head');
    return;
  }
  assert.equal(initial.activeCount, 4, 'all three small jobs fit in capacity free when the head arrived');
  assert.equal(initial.backfillCount, 3);
  assert.equal(initial.waitingCount, 1);
  assert.equal(initial.head.reservationKiB, 0);
  const small = [];
  for (const { client } of followers) small.push(await client.admit());
  const admittedIds = reservations.slice(1).map(address => followers[small.findIndex(slot => slot.slotAddress === address)].id);
  assert.deepEqual(admittedIds, [0, 1, 2], 'socket offers preserve arrival order among backfills');
  await held.release();
  const later = await job(5);
  const released = await barrier();
  assert.equal(released.activeCount, 3, 'later jobs cannot take the released holder capacity');
  assert.equal(released.waitingCount, 2);
  assert.deepEqual(positions, [1, 2], 'the head stays first and the late job queues second');
  assert.equal(heldCpuCores, 10, 'the head retains the released holder’s entire CPU grant');
  assert.equal(released.unreservedCpuCores, 0, 'untimed probes cannot borrow the protected head’s cores');
  const check = await request(root, { kind: 'check', floorKiB: 1, className: 'compilation', cpuCost: 5 });
  assert.equal((await check.next()).kind, 'refused', 'read-only checks use the same pledge'); check.socket.destroy();
  await small[0].release();
  await small[1].release();
  const runningHead = await head.admit();
  assert.equal((await barrier()).waitingCount, 1, 'head runs as soon as its floor fits');
  await runningHead.release();
  await later.admit();
});

for (const resource of ['memory', 'CPU']) test(`recovered slots pledge ${resource} releases before newer backfills`, linux, async t => {
  const clock = captureRecoveryClock(t);
  const memory = resource === 'memory';
  const { root, broker, memoryReaders } = await fixture(t, { cpuCores: 100 });
  const requests = memory ? null : await observedCpuRequests(root, [20, 40, 70]);
  const job = (units, extra = {}) => acquire(root, memory ? units : 1, t,
    { ...(requests?.get(units) ?? { cpuCost: 'host' }), ...extra });
  const first = await (await job(40)).admit();
  const second = await (await job(40)).admit();
  await broker.close();
  const replacement = createAdmissionBroker({ root, oldLockPath: join(root, 'old-admission.lock'),
    ...memoryReaders, readCpuCapacity: () => 100 });
  await replacement.start();
  t.after(() => replacement.close());
  const head = await job(70, { arrivedAt: Date.now() - headReservationDelayMs });
  const small = await job(20);
  const barrier = async () => {
    const client = await request(root, { kind: 'sample' });
    const result = await client.next(); client.socket.destroy(); return result;
  };
  await first.release();
  // Drive the existing recovery boundary deterministically after the socket closes.
  await clock.tick();
  const snapshot = await barrier();
  assert.equal(snapshot.waitingCount, 2, 'untimed recovered slots give the follower no backfill window');
  assert.equal(memory ? snapshot.head.reservationKiB : snapshot.unreservedCpuCores,
    memory ? 70 : 0, 'a recovered holder release belongs to the waiting head');
  for (let index = 0; index < 3; index++) {
    const follower = await job(20, { noWait: true });
    assert.equal((await follower.next()).reason, memory ? 'HSTACK_MEMORY_BUSY' : 'HSTACK_CPU_BUSY');
  }
  await second.release();
  await head.admit();
  const runningSmall = await small.admit();
  assert.equal((await barrier()).waitingCount, 0, 'the old head runs after enough recovered holders finish');
  await runningSmall.release();
});

test('closing the waiting head clears its released-memory pledge', linux, async t => {
  // P03 ORCH 2026-12-10 14:01 UTC: a fitting waiting head holds its floor
  // immediately; closing the head clears the hold so queued smaller jobs admit.
  let headSocket;
  const nativeWrite = Socket.prototype.write;
  t.mock.method(Socket.prototype, 'write', function (chunk, ...args) {
    if (typeof chunk === 'string' && chunk.startsWith('{')) {
      const response = JSON.parse(chunk);
      if (response.kind === 'queued' && response.queuePosition === 1 && !headSocket) headSocket = this;
    }
    return nativeWrite.call(this, chunk, ...args);
  });
  const { root } = await fixture(t, { readMemory: () => ({ availableMemoryKiB: 20, totalMemoryKiB: 20 }) });
  const held = await (await acquire(root, 10, t)).admit();
  await acquire(root, 17, t, { arrivedAt: Date.now() - headReservationDelayMs });
  const later = await acquire(root, 5, t);
  const check = await request(root, { kind: 'sample' });
  const pledged = await check.next(); check.socket.destroy();
  assert.equal(pledged.head.reservationKiB, 17);
  assert.equal(pledged.unreservedMemoryKiB, 0);
  assert.equal(pledged.waitingCount, 2);
  const closed = once(headSocket, 'close'); headSocket.destroy(); await closed;
  await later.admit();
  const cleared = await request(root, { kind: 'sample' });
  const value = await cleared.next(); cleared.socket.destroy();
  assert.equal(value.waitingCount, 0);
  assert.equal(value.head, null);
  assert.equal(value.unreservedMemoryKiB, 5);
  await held.release();
});

test('status exposes symbolic reservation head and exact queue floor buckets', linux, async t => {
  let reads = 0;
  const { root, broker } = await fixture(t, { readMemory: () => {
    reads += 1;
    return { availableMemoryKiB: 100, totalMemoryKiB: 100 };
  } });
  const holder = await acquire(root, 40, t, { arrivedAt: Date.now() - 10000 });
  const held = await holder.admit();
  const arrivedAt = Date.now() - 5000;
  const judgment = { treeIds: ['a'.repeat(40)], commandDigest: 'b'.repeat(64) };
  await acquire(root, 90, t, { className: 'compilation', arrivedAt, judgment,
    floorOptions: [{ floorKiB: 90, workers: 2 }, { floorKiB: 80, workers: 1 }] });
  // P03 ORCH 2026-12-10 14:01 UTC: fitting head (min 80 <= 100) holds free capacity;
  // smaller arrivals stay queued in their bucket until the head is granted.
  for (let index = 0; index < 3; index += 1) await acquire(root, 30, t);
  const barrier = await request(root, { kind: 'sample' });
  const snapshot = await barrier.next(); barrier.socket.destroy();
  assert.equal(snapshot.head.className, 'compilation');
  assert.equal(snapshot.head.minimumFloorKiB, 80);
  assert.ok(snapshot.head.ageMs >= 5000);
  assert.equal(snapshot.head.reservationKiB, 80);
  assert.deepEqual(snapshot.headWait, { className: 'compilation', check: 'memory-budget', requiredKiB: 80,
    availableKiB: 60, blockingSlot: { slotId: held.admitted.slotId, phase: 'running' } });
  assert.equal(snapshot.waitingByClassAndFloor.reduce((n, bucket) => n + bucket.count, 0), 4);
  assert.deepEqual(snapshot.waitingByClassAndFloor.find(bucket => bucket.className === 'compilation'), {
    className: 'compilation', floorKiB: 90, minimumFloorKiB: 80,
    floorOptions: [{ floorKiB: 90, workers: 2 }, { floorKiB: 80, workers: 1 }], count: 1,
  });
  assert.equal(broker.status().waitingByClassAndFloor.find(bucket => bucket.className === 'validation').count, 3);
  assert.equal(Object.hasOwn(snapshot, 'queue'), false);
  const audited = await requestAdmissionSample(root, { kind: 'sample', includeQueue: true });
  assert.deepEqual(audited.headWait, snapshot.headWait);
  assert.deepEqual(audited.waitingByClassAndFloor, snapshot.waitingByClassAndFloor);
  assert.equal(audited.unreservedMemoryKiB, snapshot.unreservedMemoryKiB);
  assert.deepEqual(audited.queue.waiting[0], { ...judgment, arrivedAt, waitCheck: 'memory-budget',
    resourceClass: 'compilation', queuePosition: 1, expectedStartMs: null });
  assert.deepEqual(audited.queue.waiting.slice(1).map(row => row.waitCheck), ['later-turn', 'later-turn', 'later-turn']);
  const before = reads;
  broker.status(); broker.status();
  assert.equal(reads, before, 'diagnostic projection never samples processes or memory');
  await held.release();
});

test('a job reports the remaining live host room after pending grants', linux, async t => {
  const { root } = await fixture(t, { readMemory: () => ({ availableMemoryKiB: 90, totalMemoryKiB: 100,
    hostAvailableMemoryKiB: emergencyKiB + 80, hostTotalMemoryKiB: 100 * 1024 * 1024 }) });
  const held = await (await acquire(root, 40, t)).admit();
  await acquire(root, 45, t);
  const snapshot = await requestAdmissionSample(root, { kind: 'sample', includeQueue: true });
  assert.equal(snapshot.headWait.check, 'memory-budget');
  assert.equal(snapshot.headWait.availableKiB, 40);
  assert.deepEqual(snapshot.queue.waiting.map(row => row.waitCheck), ['memory-budget']);
  await held.release();
});

test('a head outside achievable host memory still reports its host threshold and available memory', linux, async t => {
  const { root } = await fixture(t, { readMemory: () => ({ availableMemoryKiB: 50, totalMemoryKiB: 100,
    hostAvailableMemoryKiB: emergencyKiB + 19, hostTotalMemoryKiB: 100 * 1024 * 1024 }) });
  await acquire(root, 20, t, { className: 'compilation', autoHostMemoryFloorKiB: 43 });
  const snapshot = await requestAdmissionSample(root);
  assert.equal(snapshot.head, null);
  assert.deepEqual(snapshot.headWait, { className: 'compilation', check: 'memory-budget', requiredKiB: 20, availableKiB: 19 });
  const audited = await requestAdmissionSample(root, { kind: 'sample', includeQueue: true });
  assert.deepEqual(audited.queue.waiting.map(row => row.waitCheck), ['memory-budget']);
});

test('completed slots retain sampled RSS peaks by class without extra process walks or status disclosure', linux, async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  let rssKiB = 17;
  let reads = 0;
  const completionObserved = Promise.withResolvers();
  const { root, broker } = await fixture(t, {
    readSlotMemoryPeakBytes: pid => {
      if (pid !== process.pid) return null;
      completionObserved.resolve();
      return 67 * 1024;
    },
    readProcesses: () => {
      reads += 1;
      return new Map([[process.pid, { pid: process.pid, parentPid: 1, rssKiB, pssKiB: 3 }]]);
    },
  });
  const first = await acquire(root, 20, t, { className: 'source-bundle', component: '.', entry: 'node sampled-completion.mjs' });
  const held = await first.start();
  const second = await acquire(root, 1, t, { pid: 999999 });
  await second.admit();
  rssKiB = 41;
  const third = await acquire(root, 1, t, { pid: 999998 });
  await third.admit();
  const before = reads;
  assert.equal(broker.status().slotRssKiB, undefined);
  const recorded = new Promise(resolve => {
    const watcher = fs.watch(root, (_, name) => {
      if (name === 'completed-slot-memory.jsonl') { watcher.close(); resolve(); }
    });
    t.after(() => watcher.close());
  });
  now += 1_000;
  const terminalObservedAt = now;
  await held.report({ kind: 'slot-completed', status: 137 });
  await completionObserved.promise;
  now += 500;
  await held.report({ kind: 'slot-completed', status: 0, cpuMilliCores: 1000 });
  await held.release();
  await recorded;
  const rows = (await readFile(join(root, 'completed-slot-memory.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].className, 'source-bundle');
  assert.equal(rows[0].peakRssKiB, 41);
  assert.equal(rows[0].cgroupMemoryPeakBytes, 67 * 1024);
  assert.equal(rows[0].samples, 2, 'each later offer samples the unscoped holder once and READY needs no process walk');
  assert.equal(rows[0].method, 'broker-event-sampled-tree-rss');
  assert.ok(rows[0].maxGapMs >= 0);
  assert.ok(reads <= before + 1, 'completion reuses samples; only the existing release observation may walk processes');
  assert.equal(rows[0].executionId, held.admitted.slotId);
  assert.equal(rows[0].admittedAt, held.admitted.admittedAt);
  assert.equal(rows[0].exitCode, 137);
  assert.equal(rows[0].terminalObservedAt, terminalObservedAt);
  assert.equal(Date.parse(rows[0].completedAt), now);
  assert.deepEqual(Object.keys(rows[0]).sort(), ['admittedAt', 'cgroupMemoryPeakBytes', 'className', 'completedAt',
    'executionId', 'exitCode', 'floorKiB', 'maxGapMs', 'method', 'peakRssKiB', 'samples', 'terminalObservedAt'].sort());
  await assert.rejects(lstat(join(root, 'identity-durations.json')), { code: 'ENOENT' });
  await assert.rejects(lstat(join(root, 'identity-kernel-peaks.json')), { code: 'ENOENT' });
});

test('identity keys on component and entry, never the argument list; unrecorded identities use typical related history', linux, async t => {
  const gib = 1024 * 1024;
  const { root } = await fixture(t, { readMemory: () => ({ availableMemoryKiB: 100 * gib, totalMemoryKiB: 100 * gib }),
    admitDisk: () => ({ admitted: true }) });
  const settle = async () => { while ((await requestAdmissionSample(root)).activeCount !== 0) await new Promise(resolve => setImmediate(resolve)); };
  const floorFile = join(root, 'floor.txt');
  const entryA = join(root, 'entry-a.mjs');
  const entryB = join(root, 'entry-b.mjs');
  const record = `import{writeFileSync}from"node:fs";writeFileSync(${JSON.stringify(floorFile)},process.env.HAPPIER_HEAVYWEIGHT_ADMISSION_FLOOR_KIB)`;
  await writeFile(entryA, record); await writeFile(entryB, record);
  const coldFloorKiB = HEAVYWEIGHT_COMMAND_RESOURCES.compilation.memoryKiB;
  const run = (entry, files, peakKiB, className = 'compilation') => runAdmissionCommand({ root, className, floorKiB: coldFloorKiB,
    machine: 'fixture', repoDir: root, cacheBaseDir: root, env: {}, projects: ['.'], readJobPeakKiB: () => peakKiB,
    command: process.execPath, args: [entry, ...files] });
  const admittedFloor = async () => Number(await readFile(floorFile, 'utf8'));
  assert.equal(await run(entryA, ['alpha.test.mjs'], 1 * gib), 0); await settle();
  assert.equal(await admittedFloor(), coldFloorKiB, 'a class without kernel history reserves its floor');
  assert.equal(await run(entryB, ['beta.test.mjs'], 9 * gib), 0); await settle();
  assert.equal(await admittedFloor(), 1 * gib, 'an unrecorded identity uses the 1 GiB related history so far');
  assert.equal(await run(entryA, ['gamma.test.mjs', 'delta.test.mjs'], 1 * gib), 0); await settle();
  assert.equal(await admittedFloor(), 1 * gib, 'new arguments for a recorded entry keep its identity');
  await writeFile(join(root, 'entry-c.mjs'), record);
  assert.equal(await run(join(root, 'entry-c.mjs'), ['x.test.mjs'], 1 * gib), 0); await settle();
  assert.equal(await admittedFloor(), 1 * gib, 'an unrecorded entry uses the related median');
});

test('an unrecorded identity starts from its command family or package set, with a class median as the last fallback', linux, async t => {
  const gib = 1024 * 1024;
  const { root, broker } = await fixture(t, { readMemory: () => ({ availableMemoryKiB: 100 * gib, totalMemoryKiB: 100 * gib }),
    admitDisk: () => ({ admitted: true }) });
  const key = (entry, projects, component = '.') => JSON.stringify(['compilation', component, entry, [...projects].sort()]);
  const fixtureCompile = 'node scripts/workspaces/runTypeScriptCli.mjs';
  const checker = 'node scripts/workspaces/checkCommitTypeCoherence.mjs';
  await writeFile(join(root, 'identity-kernel-peaks.json'), JSON.stringify({
    [key(fixtureCompile, ['packages/plugin-sdk/fixtures/a/tsconfig.json'])]: [Math.round(1.4 * gib)],
    [key(checker, ['.'])]: [Math.round(32.7 * gib)],
    [key(checker, ['apps/cli', 'apps/ui'])]: [17 * gib],
    [key(checker, ['apps/bootstrap', 'apps/cli', 'apps/desktop', 'apps/server'])]: [Math.round(39.9 * gib)],
    [key('pnpm run typecheck:local', ['packages/plugins/machine-lima'], 'packages/plugins/machine-lima')]: [Math.round(4.8 * gib)],
  }));
  const reserved = async identity => {
    const held = await (await acquire(root, 38 * gib, t, { className: 'compilation', resourceClass: 'compilation',
      commandClass: 'compilation', component: '.', ...identity })).admit();
    const floorKiB = broker.status().reservedMemoryKiB;
    await held.release();
    return floorKiB;
  };
  assert.equal(await reserved({ entry: fixtureCompile, projects: ['packages/plugin-sdk/fixtures/b/tsconfig.json'] }), 1.5 * gib,
    'a new fixture compile takes its command family median (1.4 GiB), not the 39.9 GiB class maximum');
  assert.equal(await reserved({ entry: checker, projects: ['apps/cli'] }), 33 * gib,
    'a package set inside recorded runs of the same command takes their median');
  assert.equal(await reserved({ entry: 'pnpm run typecheck:local', projects: ['packages/plugins/machine-lima'],
    component: 'packages/plugins/machine-lima-copy' }), 5 * gib, 'the same command in another component is the same family');
  assert.equal(await reserved({ entry: 'node other-checker.mjs', projects: ['apps/cli', 'apps/ui'] }), 17 * gib,
    'an unknown command on a recorded package set uses that package set\'s history');
  assert.equal(await reserved({ entry: 'node other-checker.mjs', projects: ['apps/website'] }), 17 * gib,
    'with no closer related record the class median applies');
});

test('commit coherence compiles share one memory-budgeted slot across checkouts on a host', linux, async t => {
  const gib = 1024 * 1024;
  const { root, broker } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB: 120 * gib, totalMemoryKiB: 128 * gib }),
    admitDisk: () => ({ admitted: true }), checkDisk: () => ({ admitted: true }),
  });
  const base = { root, className: 'gate-type-coherence', floorKiB: 36 * gib,
    machine: 'fixture', repoDir: root, cacheBaseDir: root, env: {} };
  const entered = Promise.withResolvers();
  const hold = Promise.withResolvers();
  const first = runAdmittedTask({ ...base, projects: ['apps/ui'] }, async env => {
    entered.resolve(env);
    return await hold.promise;
  });
  t.after(() => hold.resolve(0));
  const inherited = await Promise.race([entered.promise, first.then(() => assert.fail('first gate did not start'))]);
  assert.equal(await runAdmittedTask({ ...base, env: inherited }, () => 0), 0,
    'the native compiler leaf reuses the admitted gate resource');
  const secondRepo = await mkdtemp(join(root, 'second-checkout-'));
  await assert.rejects(runAdmittedTask({ ...base, repoDir: secondRepo, projects: ['apps/server'], noWait: true },
    () => assert.fail('a second coherence compile started before the first finished')), { code: 'HSTACK_WORKSPACE_RESOURCE_BUSY' });
  assert.equal(Number(inherited.HAPPIER_HEAVYWEIGHT_ADMISSION_FLOOR_KIB), 36 * gib, 'the gate acquires the measured native high-water envelope');
  const second = runAdmittedTask({ ...base, repoDir: secondRepo, projects: ['apps/server'] }, () => 0);
  const ordinary = await (await acquire(root, gib, t)).admit();
  hold.resolve(0);
  assert.equal(await first, 0);
  assert.equal(await second, 0);
  await ordinary.release();
});

test('a full coherence compiler keeps its launch commitment until payload start', linux, async t => {
  const gib = 1024 * 1024;
  const clock = captureRecoveryClock(t);
  const { root } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB: 65 * gib, totalMemoryKiB: 80 * gib,
      hostAvailableMemoryKiB: 114 * gib, hostTotalMemoryKiB: 251 * gib }),
    readSlotWorkingSetKiB: pid => pid === 23000 ? 2 * gib : null,
  });
  const request = { className: 'compilation', resourceClass: 'gate-type-coherence',
    durationClass: 'compilation', p99DurationMs: 1000, autoHostMemoryFloorKiB: 62 * gib };
  const holder = await (await acquire(root, 36 * gib, t, { ...request, pid: 23000 })).admit();
  await clock.tick();
  const second = await acquire(root, 36 * gib, t, { ...request, noWait: true });
  assert.equal((await second.next()).reason, 'HSTACK_MEMORY_BUSY');
  const small = await (await acquire(root, gib, t, { noWait: true })).admit();
  await small.release();
  await holder.release();
  const next = await (await acquire(root, 36 * gib, t, request)).admit();
  await next.release();
});

test('a running job owes its peak until it exits, even after it falls back', linux, async t => {
  // Owner r277 amended by P03 2026-12-23 22:05: a running job owes
  // max(booked, observed peak) minus current use until it exits. windows2-linux:
  // a source-bundle booked at 12 GiB passed it, fell back, and a validation
  // booked at 8.6 GiB was admitted beside it; the bundle then climbed to 13 GiB.
  const gib = 1024 * 1024;
  const totalKiB = 22547208;
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const clock = captureRecoveryClock(t);
  let bundleResidentKiB = null;
  let hostAvailableMemoryKiB = totalKiB - 1 * gib;
  const { root } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB: hostAvailableMemoryKiB, totalMemoryKiB: totalKiB,
      hostAvailableMemoryKiB, hostTotalMemoryKiB: totalKiB }),
    readSlotWorkingSetKiB: pid => pid === 23000 ? bundleResidentKiB : null,
  });
  const bundle = await (await acquire(root, 12 * gib, t, { pid: 23000 })).start();
  bundleResidentKiB = 12.5 * gib;
  hostAvailableMemoryKiB = totalKiB - 13.5 * gib;
  // The waiting validation is what keeps the broker sampling, as on windows2.
  const validation = await acquire(root, Math.round(8.63 * gib), t, { pid: 23001 });
  const decision = validation.next();
  now += 1001;
  await clock.tick();
  assert.equal((await requestAdmissionSample(root)).residentMemoryKiB, 12.5 * gib, 'the peak is observed');
  bundleResidentKiB = 5 * gib;
  hostAvailableMemoryKiB = totalKiB - 6 * gib;
  now += 1001;
  await clock.tick();
  assert.equal((await requestAdmissionSample(root)).reservedMemoryKiB, 12.5 * gib, 'it still owes its observed peak');
  assert.equal(await Promise.race([decision.then(response => response.kind),
    requestAdmissionSample(root).then(() => 'waiting')]), 'waiting', 'the 8.6 GiB validation must wait');
  await bundle.release();
  assert.equal((await decision).kind, 'reserved', 'it starts once the bundle exits');
});

test('a routed command is identified by its own argv, not the remote wrapper script', linux, async t => {
  // P03-QUEUE-AUDIT 1.3: routed validation reserved 3.5-6.5 GiB p50 against
  // recorded peaks of 1.1-1.7 GiB. Its admitted payload is the dispatcher's
  // \`bash -c <wrapper>\`, whose text embeds the file list, so the identity never
  // repeated and every run took a related or class maximum.
  const gib = 1024 * 1024;
  const { root } = await fixture(t, { readMemory: () => ({ availableMemoryKiB: 100 * gib, totalMemoryKiB: 100 * gib }),
    admitDisk: () => ({ admitted: true }) });
  await writeFile(join(root, 'identity-kernel-peaks.json'), JSON.stringify({
    [JSON.stringify(['validation', 'apps/ui', 'vitest', ['.']])]: [1.5 * gib],
    [JSON.stringify(['validation', '.', 'node other.mjs', ['.']])]: [9 * gib] }));
  const floorFile = join(root, 'floor.txt');
  const wrapper = `set -euo pipefail; cd -- apps/ui; node -e 'require("node:fs").writeFileSync(${JSON.stringify(floorFile)}, process.env.HAPPIER_HEAVYWEIGHT_ADMISSION_FLOOR_KIB)' x.test.ts`;
  const previous = process.exitCode;
  await runAdmissionClient(['--run', `--root=${root}`, '--class=validation', `--floor-kib=${2 * gib}`, '--machine=fixture',
    '--projects=.', `--repo=${root}`, '--identity-cwd=apps/ui',
    ...['pnpm', 'exec', 'vitest', 'run', 'sources/a.test.ts'].map(arg => `--identity-arg=${arg}`),
    '--', 'bash', '-c', wrapper]);
  assert.equal(process.exitCode, 0);
  process.exitCode = previous;
  assert.equal(Number(await readFile(floorFile, 'utf8')), 1.5 * gib, 'the run reserves its own recorded identity peak');
});

test('a memory watch respects the inherited disk floor and leaves capacity intact on an observation error', linux, async t => {
  const gib = 1024 * 1024;
  const { root } = await fixture(t, { readMemory: () => ({ availableMemoryKiB: gib / 2, totalMemoryKiB: 8 * gib }),
    checkDisk: request => inspectWorkerDiskBudget({ ...request, commandClass: request.className,
      observeFilesystem: () => ({ device: 'fixture', totalBytes: 32 * gib * 1024, availableBytes: 16 * gib * 1024 }) }) });
  withPatchedProcessEnv(t, { HAPPIER_STACK_PM_CACHE_BASE_DIR: root, HAPPIER_REMOTE_EXEC_COMMAND_TEMP: root,
    HAPPIER_ADMISSION_HOST_DISK_FLOOR_BYTES: String(32 * gib * 1024) });
  const admission = await projectExactAdmission({ repoDir: root, phase: 'GREEN', request: {
    green: 'a'.repeat(40), command: ['node', '--test', 'test.mjs'], tests: [], component: '.', resourceClass: 'focused-validation' } });
  let send;
  const watch = watchAdmissionSamples(root, { signal: t.signal, capacity: true, placement: true,
    onCapacityMemoryOffer: offer => { send = offer; } });
  t.after(() => watch.return());
  const { capacityWatchId, placement } = (await watch.next()).value;
  const offer = async (attemptId, hostDiskFloorBytes) => {
    assert.ok(send({ admission, attemptId, arrivedAt: Date.now(), capacityOfferId: attemptId, capacityWatchId,
      hostDiskFloorBytes }, placement));
    return (await watch.next()).value;
  };
  assert.equal((await offer('inherited')).capacityWatchArmed, undefined);
  assert.equal((await offer('override', 0)).capacityWatchArmed, true);
  await writeFile(join(root, 'host-disk-floor-bytes'), 'invalid');
  assert.equal((await offer('unknown', 0)).capacityWatchArmed, undefined);
  assert.equal((await requestAdmissionSample(root)).unreservedMemoryKiB, placement.unreservedMemoryKiB);
});

test('a memory watch uses learned identity prices and releases an aged nomination on withdrawal', linux, async t => {
  const gib = 1024 * 1024;
  const inspectDisk = request => inspectWorkerDiskBudget({ ...request, commandClass: request.className,
    observeFilesystem: () => ({ device: 'fixture', totalBytes: 32 * gib * 1024, availableBytes: 16 * gib * 1024 }) });
  const { root } = await fixture(t, { checkDisk: inspectDisk, admitDisk: inspectDisk, readMemory: () => ({ availableMemoryKiB: 4 * gib,
    totalMemoryKiB: 4 * gib }), readCpuPressure: () => 0 });
  const resourceClass = 'focused-validation-ui';
  await writeFile(join(root, 'identity-kernel-peaks.json'), JSON.stringify({
    [JSON.stringify([resourceClass, 'apps/ui', 'vitest', ['.']])]: [gib / 2],
    [JSON.stringify([resourceClass, 'apps/ui', 'node big.mjs', ['.']])]: [2 * gib],
  }));
  const holder = await (await acquire(root, 3 * gib, t)).admit();
  const watch = await request(root, { kind: 'watch', capacity: true, placement: true });
  t.after(() => watch.socket.destroy());
  const { capacityWatchId } = await watch.next();
  const offer = (entry, id, minimumFreeBytes) => {
    watch.socket.write(JSON.stringify({ kind: 'watch-memory', capacityWatchId, capacityHeadId: id, capacityOfferId: id,
      className: 'validation', resourceClass, entry, component: 'apps/ui', projects: ['.'], cpuCost: 1, floorKiB: 3 * gib,
      arrivedAt: Date.now() - 2 * headReservationDelayMs, repoDir: root, cacheBaseDir: root, diskScratch: root, minimumFreeBytes }) + '\n');
    return watch.next();
  };
  assert.equal((await offer('vitest', 'fits')).capacityWatchArmed, undefined);
  const minimumFreeBytes = 32 * gib * 1024;
  assert.equal((await offer('node big.mjs', 'both', minimumFreeBytes)).capacityWatchArmed, undefined,
    'an impossible disk floor must reach the native refusal even when memory is short');
  const native = await acquire(root, 3 * gib, t, { resourceClass, component: 'apps/ui', entry: 'node big.mjs',
    projects: ['.'], noWait: true, cpuCost: 1, minimumFreeBytes, diskScratch: root });
  assert.equal((await native.next()).reason, 'HSTACK_DISK_UNAVAILABLE');
  assert.equal((await requestAdmissionSample(root)).waitingCount, 0);
  assert.equal((await offer('node big.mjs', 'heavy')).capacityHeadHeld, true);
  assert.equal((await requestAdmissionSample(root)).waitingCount, 1);
  watch.socket.write(JSON.stringify({ kind: 'drop-capacity-head', capacityHeadId: 'heavy' }) + '\n');
  await offer('vitest', 'after-drop');
  const status = await requestAdmissionSample(root);
  assert.equal(status.waitingCount, 0);
  assert.equal(status.activeCount, 1);
  await holder.release();
});

// P03-SPLIT-AUDIT-A P1-4: placement sized commands by the class floor while the
// broker reserved the identity's recorded peak. A sample names the identity, and the
// broker answers with the floor it would reserve for it, so placement uses one rule.
test('a sample for a routed command answers the floor the broker would reserve for its identity', linux, async t => {
  const gib = 1024 * 1024;
  const { root } = await fixture(t, { readMemory: () => ({ availableMemoryKiB: 100 * gib, totalMemoryKiB: 100 * gib }),
    admitDisk: () => ({ admitted: true }) });
  await writeFile(join(root, 'identity-kernel-peaks.json'), JSON.stringify({
    [JSON.stringify(['compilation-ui', 'apps/ui', 'vitest', ['.']])]: [1.5 * gib] }));
  const sample = async identityArgs => {
    let written = '';
    const write = t.mock.method(process.stdout, 'write', chunk => { written += chunk; return true; });
    try {
      await runAdmissionClient(['--sample', `--root=${root}`, '--class=compilation-ui', `--floor-kib=${20 * gib}`,
        '--projects=.', `--repo=${root}`, '--identity-cwd=apps/ui', ...identityArgs.map(arg => `--identity-arg=${arg}`)]);
    } finally { write.mock.restore(); }
    return JSON.parse(written);
  };
  assert.equal((await sample(['pnpm', 'exec', 'vitest', 'run', 'sources/a.test.ts'])).identityFloorKiB, 1.5 * gib,
    'a recorded identity is sized by its recorded peak, as its reservation will be');
  assert.equal((await sample(['node', 'unrecorded.mjs'])).identityFloorKiB, 20 * gib,
    'an unrecorded app compiler projects the same cold envelope its reservation uses');
});

test('a newly classified full CLI compile waits for its declared envelope before it can learn its own peak', linux, async t => {
  const gib = 1024 * 1024;
  let availableMemoryKiB = 14 * gib;
  const { root } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB, totalMemoryKiB: 64 * gib }),
    admitDisk: () => ({ admitted: true }),
  });
  const resourceClass = 'compilation-cli';
  const component = 'apps/cli';
  const entry = 'bash alpha15-verdict.sh';
  const projects = ['apps/cli'];
  const identity = { className: 'compilation', resourceClass, component, entry, projects };
  const declaredFloor = HEAVYWEIGHT_COMMAND_RESOURCES[resourceClass].memoryKiB;
  await writeFile(join(root, 'identity-kernel-peaks.json'), JSON.stringify({
    [JSON.stringify(['focused-validation-cli', component, entry, projects])]: [159_708],
    [JSON.stringify([resourceClass, component, 'node cli-harness.mjs', projects])]: [159_708],
  }));

  const waiting = await acquire(root, declaredFloor, t, { ...identity, queueFirst: true });
  const sample = await requestAdmissionSample(root);
  assert.equal(sample.activeCount, 0, '14 GiB does not fit the declared compiler envelope');
  assert.equal(sample.waitingCount, 1, 'the compile keeps its queue turn');
  assert.equal(sample.queuedMemoryKiB, declaredFloor, 'another workload cannot size the full CLI compile');

  availableMemoryKiB = 20 * gib;
  await requestAdmissionSample(root);
  const first = await waiting.admit();
  assert.equal(first.reserved.floorKiB, declaredFloor);
  await first.report({ kind: 'slot-working-set', ...identity, peakKiB: Math.round(16.49 * gib) });
  await first.release();
  while ((await requestAdmissionSample(root)).activeCount) await new Promise(resolve => setImmediate(resolve));

  const next = await (await acquire(root, declaredFloor, t, identity)).admit();
  assert.equal(next.reserved.floorKiB, 16.5 * gib, 'the same correctly declared command can use its own working-set peak');
  await next.release();
});

test('unprofiled package builds keep the measured cold floor despite smaller related builds', linux, async t => {
  const gib = 1024 * 1024;
  let availableMemoryKiB = 6 * gib;
  const { root } = await fixture(t, { readMemory: () => ({ availableMemoryKiB, totalMemoryKiB: 25 * gib }) });
  const resourceClass = 'package-dist';
  const component = 'packages/cli-common';
  const entry = 'pnpm run build:local';
  await writeFile(join(root, 'identity-kernel-peaks.json'), JSON.stringify({
    [JSON.stringify([resourceClass, 'packages/other', entry, ['.']])]: [2.5 * gib],
    [JSON.stringify([resourceClass, component, 'pnpm run build:retained', ['.']])]: [3 * gib],
  }));
  const options = { className: resourceClass, resourceClass, component, projects: ['.'], noWait: true };
  const cold = await acquire(root, 5.5 * gib, t, { ...options, entry });
  assert.equal((await cold.next()).reason, 'HSTACK_MEMORY_BUSY', 'the observed cold build needs more than 6 GiB');
  const warm = await (await acquire(root, 5.5 * gib, t, { ...options, entry: 'pnpm run build:retained' })).admit();
  assert.equal(warm.reserved.floorKiB, 3 * gib, 'the same identity can use its own recorded peak');
  await warm.release();
  availableMemoryKiB = 12 * gib;
  const ready = await (await acquire(root, 5.5 * gib, t, { ...options, entry })).admit();
  assert.equal(ready.reserved.floorKiB, 7 * gib, 'the broker maps the retained cold floor to the current measured envelope');
  await ready.release();
});

test('a queued request uses its own newly recorded peak instead of its initial class estimate', linux, async t => {
  const gib = 1024 * 1024;
  let availableMemoryKiB = 35 * gib;
  const { root } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB, totalMemoryKiB: 50 * gib }),
    admitDisk: () => ({ admitted: true }),
  });
  await writeFile(join(root, 'identity-kernel-peaks.json'), JSON.stringify({
    [JSON.stringify(['compilation', '.', 'node unrelated.mjs', ['apps/ui']])]: [22 * gib],
  }));
  const identity = { className: 'compilation', resourceClass: 'compilation',
    component: 'apps/cli', entry: 'pnpm run typecheck', projects: ['apps/cli'] };
  const active = await (await acquire(root, 30 * gib, t, identity)).admit();
  assert.equal(active.reserved.floorKiB, 22 * gib);

  const queued = await acquire(root, 30 * gib, t, {
    ...identity, floorOptions: [{ floorKiB: 8 * gib, workers: 8 }, { floorKiB: 4 * gib, workers: 4 }],
  });
  let sample;
  do { sample = await requestAdmissionSample(root); } while (sample.waitingCount === 0);
  assert.equal(sample.head.minimumFloorKiB, 22 * gib);

  // The first run supplies a precise peak while its successor stays connected.
  // There is still insufficient memory for the old estimate after release.
  availableMemoryKiB = 15 * gib;
  await active.report({ kind: 'slot-working-set', ...identity, peakKiB: 4.25 * gib });
  await active.release();
  const before = sample.sampleCount;
  do { sample = await requestAdmissionSample(root); } while (sample.sampleCount === before);
  assert.equal(sample.waitingCount, 0, 'the live waiter should no longer hold its old class estimate');
  const next = await queued.admit();
  assert.equal(next.reserved.floorKiB, 4.5 * gib);
  assert.equal(next.reserved.workers, 4);
  await next.release();
});

for (const [resource, peakGiB] of [['disk', 1.5], ['memory', 4.5]]) test(`an offer returned at ${resource} recheck uses the newly learned ${peakGiB} GiB peak`, linux, async t => {
  const gib = 1024 * 1024;
  let diskBusy = false;
  let readyFree = 8 * gib;
  const { root } = await fixture(t, {
    readHostMemory: () => ({ hostAvailableMemoryKiB: emergencyKiB + readyFree }),
    readMemory: () => ({ availableMemoryKiB: 8 * gib, totalMemoryKiB: 8 * gib, hostAvailableMemoryKiB: emergencyKiB + 8 * gib }),
    admitDisk: () => ({ admitted: true }),
    checkDisk: () => {
      if (!diskBusy) return { admitted: true };
      diskBusy = false;
      return { admitted: false, waitingForReservations: true };
    },
  });
  const identity = { className: 'validation', component: '.', entry: 'node suite.mjs', projects: ['.'] };
  const sibling = await (await acquire(root, 3 * gib, t, identity)).admit();
  const pending = await acquire(root, 3 * gib, t, { ...identity, autoHostMemoryFloorKiB: 5 * gib });
  assert.equal((await pending.next()).floorKiB, 3 * gib);
  await sibling.report({ kind: 'slot-working-set', ...identity, peakKiB: peakGiB * gib });
  await sibling.release();
  assert.equal((await requestAdmissionSample(root)).reservedMemoryKiB, 3 * gib, 'the outstanding offer stays intact');

  if (resource === 'disk') diskBusy = true;
  else readyFree = 3 * gib - 1;
  pending.socket.write(JSON.stringify({ kind: 'ready', recheckHostMemoryFloor: true }) + '\n');
  assert.equal((await pending.next('capacity-wait')).releasedReservation, true);
  readyFree = 8 * gib;
  const admitted = await pending.admit();
  assert.equal(admitted.admitted.floorKiB, peakGiB * gib);
  await admitted.release();
});

test('twenty simultaneous requests preserve five unmeasured reservations through succession', linux, async t => {
  const gib = 1024 * 1024;
  const floorKiB = 2 * gib;
  const readMemory = () => ({ availableMemoryKiB: 5 * floorKiB, totalMemoryKiB: 64 * gib });
  const readSlotWorkingSetKiB = () => null;
  const { root, broker, memoryReaders } = await fixture(t, { readMemory, readSlotWorkingSetKiB,
    admitDisk: () => ({ admitted: true }) });
  const requestOptions = { noWait: true, className: 'compilation', resourceClass: 'compilation' };
  const burst = () => Promise.all(Array.from({ length: 20 }, () => acquire(root, floorKiB, t, requestOptions)));
  const offers = async clients => {
    const decisions = await Promise.all(clients.map(client => client.next()));
    assert.ok(decisions.every(result => result.kind === 'reserved' || result.reason === 'HSTACK_MEMORY_BUSY'));
    return decisions.filter(result => result.kind === 'reserved').length;
  };

  const clients = await burst();
  assert.equal(await offers(clients), 5, 'five bounds fit before any payload starts');
  for (const client of clients) client.socket.destroy();
  const holders = await Promise.all(Array.from({ length: 5 }, async () =>
    (await acquire(root, floorKiB, t, requestOptions)).admit()));
  const before = await requestAdmissionSample(root);
  assert.equal(before.reservedMemoryKiB, 5 * floorKiB);
  await broker.close();

  const replacement = createAdmissionBroker({ root, ...memoryReaders, readCpuCapacity: () => 128, readSlotWorkingSetKiB,
    admitDisk: () => ({ admitted: true }) });
  t.after(() => replacement.close());
  await replacement.start();
  assert.equal(await offers(await burst()), 0, 'a successor cannot offer a sixth reservation while the first five have no scope measurement');
  const after = await requestAdmissionSample(root);
  assert.equal(after.activeCount, 5);
  assert.equal(after.reservedMemoryKiB, before.reservedMemoryKiB);
  assert.equal(after.reservedCpuCores, before.reservedCpuCores);
  for (const holder of holders) await holder.release();
});

test('a recovered running slot uses live memory after a working-set dip', linux, async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  let availableMemoryKiB = 100;
  const readMemory = () => ({ availableMemoryKiB, totalMemoryKiB: 100 });
  let workingSetKiB = null;
  const readSlotWorkingSetKiB = () => workingSetKiB;
  const { root, broker, memoryReaders } = await fixture(t, { readMemory, readSlotWorkingSetKiB });
  const identity = { className: 'compilation', component: 'apps/ui', entry: 'node scripts/workspaces/runTypeScriptCli.mjs', projects: ['.'] };
  const key = JSON.stringify([identity.className, identity.component, identity.entry, identity.projects]);
  await writeFile(join(root, 'identity-durations.json'), JSON.stringify({ [key]: [1000, 4000, 2000] }));
  const started = Promise.withResolvers();
  const finished = Promise.withResolvers();
  const task = runAdmittedTask({ root, floorKiB: 60, repoDir: root, env: {}, ...identity }, async () => {
    started.resolve();
    return await finished.promise;
  });
  t.after(async () => { finished.resolve(); await task; });
  await started.promise;

  assert.equal((await requestAdmissionSample(root)).unreservedMemoryKiB, 40, 'an unmeasured payload keeps the entire grant');
  await broker.close();

  availableMemoryKiB = 88;
  workingSetKiB = 12;
  now += 100;
  const replacement = createAdmissionBroker({ root, ...memoryReaders, readSlotWorkingSetKiB,
    readHostMemory: () => ({ hostTotalMemoryKiB: 100 * 1024 * 1024, hostAvailableMemoryKiB: emergencyKiB + 84 }),
    readSlotMemoryPeakBytes: () => 16 * 1024, readCpuCapacity: () => 128 });
  t.after(() => replacement.close());
  await replacement.start();
  await sampleHolderWorkingSet(root, t, 12);
  assert.equal((await requestAdmissionSample(root)).reservedMemoryKiB, 60,
    'the successor keeps the original grant and credits current usage');
  workingSetKiB = 8;
  await sampleHolderWorkingSet(root, t, 8);
  assert.equal((await requestAdmissionSample(root)).reservedMemoryKiB, 60);

  // The same process requests another slot. Its existing pages belong
  // to the recovered holder alone, even at the READY recheck.
  const next = await acquire(root, 32, t, { noWait: true, pid: process.pid });
  const result = await next.admit(async () => {
    assert.equal((await requestAdmissionSample(root)).reservedMemoryKiB, 92);
    workingSetKiB = 7;
  });
  await result.release();
});

for (const status of [0, 1]) {
  test(`broker succession records duration only for a successful recovered payload (exit ${status})`,
    { ...linux, timeout: 10_000 }, async t => {
      let now = Date.now();
      t.mock.method(Date, 'now', () => now);
      const { root, broker, memoryReaders } = await fixture(t);
      const identity = { className: 'focused-validation', component: '.', entry: 'node recovered-duration.mjs', projects: [] };
      const key = JSON.stringify([identity.className, identity.component, identity.entry, identity.projects]);
      const history = join(root, 'identity-durations.json');
      await writeFile(history, '{}');
      const admittedAt = now;
      const started = Promise.withResolvers();
      const finish = Promise.withResolvers();
      const task = runAdmittedTask({ root, repoDir: root, env: {}, floorKiB: 60, ...identity }, () => {
        started.resolve();
        return finish.promise;
      });
      t.after(async () => { finish.resolve(status); await task; });
      await started.promise;

      now += 1_000;
      await broker.close();
      const replacement = createAdmissionBroker({ root, ...memoryReaders, readCpuCapacity: () => 128 });
      t.after(() => replacement.close());
      await replacement.start();
      assert.equal((await requestAdmissionSample(root)).activeCount, 1);

      now += 2_000;
      finish.resolve(status);
      assert.equal(await task, status);
      while ((await requestAdmissionSample(root)).activeCount !== 0) await new Promise(setImmediate);
      const saved = JSON.parse(await readFile(history, 'utf8'));
      assert.deepEqual(saved[key], status === 0 ? [3_000] : undefined);
      const record = JSON.parse((await readFile(join(root, 'completed-slot-memory.jsonl'), 'utf8')).trim());
      assert.match(record.executionId, /^[a-f0-9-]{36}$/);
      assert.equal(record.admittedAt, admittedAt);
      assert.equal(record.exitCode, status);
      assert.equal(record.terminalObservedAt, now);
    });
}

test('a retained legacy holder reports an exit without inventing its admission time', linux, async t => {
  const { root, broker, memoryReaders } = await fixture(t);
  const held = await (await acquire(root, 20, t)).admit();
  await broker.close();
  const replacement = createAdmissionBroker({ root, ...memoryReaders });
  t.after(() => replacement.close());
  await replacement.start();
  await held.report({ kind: 'slot-identity', className: 'validation' });
  await held.report({ kind: 'slot-completed', status: 0 });
  await held.release();
  while ((await requestAdmissionSample(root)).activeCount !== 0) await new Promise(setImmediate);
  const record = JSON.parse((await readFile(join(root, 'completed-slot-memory.jsonl'), 'utf8')).trim());
  assert.equal(record.exitCode, 0);
  assert.ok(Number.isSafeInteger(record.terminalObservedAt));
  assert.ok(!Object.hasOwn(record, 'admittedAt'));
  assert.ok(!Object.hasOwn(record, 'executionId'));
});

test('working-set reads count only memory the kernel cannot simply give back', linux, () => {
  const scope = `/user.slice/user-${process.getuid()}.slice/user@${process.getuid()}.service/happier.slice/happier-jobs.slice/happier-jobs-123-fixture.scope`;
  const files = new Map([
    ['/proc/123/cgroup', `0::${scope}\n`],
    ['/proc/self/cgroup', '0::/\n'],
    [`/sys/fs/cgroup${scope}/memory.stat`, 'anon 1048576\nfile 104857600\nshmem 65536\nkernel 49152\nslab_reclaimable 16384\n'],
  ]);
  const read = file => {
    assert.ok(files.has(file), `unexpected read: ${file}`);
    return files.get(file);
  };
  assert.equal(admissionMemory.readProcessJobScopeWorkingSetKiB(123, read), 1120);
});

test('a retained client can finish after the broker switches to working-set samples', linux, async t => {
  const { root } = await fixture(t);
  const status = await runAdmittedTask({
    root, className: 'validation', floorKiB: 1, machine: 'fixture', env: {},
    // The predecessor client resolves this export only after its payload exits.
    readJobPeakKiB: async () => (await import('./admission_memory.mjs')).readJobScopePeakKiB(),
  }, async () => 23);
  assert.equal(status, 23);
});

test('recent working sets replace a historical outlier and survive succession', linux, async t => {
  const gib = 1024 * 1024;
  const { root, broker, memoryReaders } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB: 100 * gib, totalMemoryKiB: 100 * gib }),
  });
  const identity = { className: 'compilation', component: 'apps/stack', entry: 'node --test', projects: ['.'] };
  const key = JSON.stringify(['compilation', identity.component, identity.entry, identity.projects]);
  const legacyKey = JSON.stringify(['compilation', '.', 'node previous.mjs', ['.']]);
  const target = join(root, 'identity-kernel-peaks.json');
  await writeFile(target, JSON.stringify({ successfulWorkingSets: ['compilation'],
    [key]: [39 * gib, ...Array(18).fill(6 * gib)], [legacyKey]: 45 * gib }));
  assert.equal(broker.recordedIdentityFloorKiB({ ...identity, floorKiB: 38 * gib }), 39 * gib);
  const run = async peakKiB => {
    await runAdmittedTask({ root, ...identity, floorKiB: 38 * gib, machine: 'fixture', repoDir: root,
      cacheBaseDir: root, env: {}, readJobPeakKiB: () => peakKiB }, async () => 0);
    while ((await requestAdmissionSample(root)).activeCount) await new Promise(resolve => setImmediate(resolve));
  };
  await run(6 * gib);
  assert.equal(broker.recordedIdentityFloorKiB({ ...identity, floorKiB: 38 * gib }), 6 * gib,
    'p95 discounts one outlier once there are 20 completed observations');
  await run(5 * gib);
  const stored = JSON.parse(await readFile(target, 'utf8'));
  assert.deepEqual(stored[key], [...Array(19).fill(6 * gib), 5 * gib], 'keeps the newest 20 in completion order');
  assert.equal(stored[legacyKey], undefined, 'scalar lifetime peaks are not part of the new cache');
  const successor = createAdmissionBroker({ root, ...memoryReaders });
  assert.equal(successor.recordedIdentityFloorKiB({ ...identity, floorKiB: 38 * gib }), 6 * gib);
});

test('broker observations preserve an in-flight working-set peak above the terminal sample', linux, async t => {
  const gib = 1024 * 1024;
  let scopeKiB = 1 * gib;
  const { root } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB: 100 * gib, totalMemoryKiB: 100 * gib }),
    readSlotWorkingSetKiB: () => scopeKiB,
  });
  const identity = { className: 'compilation', component: '.', entry: 'node --test', projects: ['.'] };
  await runAdmittedTask({ root, ...identity, floorKiB: 10 * gib, machine: 'fixture', repoDir: root,
    cacheBaseDir: root, env: {}, readJobPeakKiB: () => scopeKiB }, async () => {
    scopeKiB = 4 * gib;
    const observer = await (await acquire(root, 1, t, { pid: 999999 })).admit();
    scopeKiB = 1 * gib;
    await observer.release();
    return 0;
  });
  while ((await requestAdmissionSample(root)).activeCount) await new Promise(resolve => setImmediate(resolve));
  assert.equal((await requestAdmissionSample(root, { kind: 'sample', identity: { ...identity,
    resourceClass: identity.className, floorKiB: 10 * gib } })).identityFloorKiB, 4 * gib);
});

test('finite Expo exports charge exactly their worker bound alongside nl3 reservations', linux, async t => {
  const gib = 1024 * 1024;
  const { sourceWebExportArgs } = await import('../../build/sourceWebExportArgs.mjs');
  const identity = { className: 'source-web-export', component: '.', projects: ['.'],
    entry: 'node apps/stack/scripts/build/build_source_web_ui.mjs' };
  for (const { name, cpuPeak, memoryPeak, expectedWorkers, override } of [
    { name: 'cold', expectedWorkers: 8 },
    { name: 'learned CPU', cpuPeak: 6000, expectedWorkers: 9, override: '0' },
    { name: 'learned CPU and 9 GiB working set', cpuPeak: 6000, memoryPeak: 9 * gib, expectedWorkers: 2, override: '47' },
  ]) {
    await t.test(name, async t => {
      const { root } = await fixture(t, { cpuCores: 128, readCpuPressure: () => 20,
        readMemory: () => ({ availableMemoryKiB: 70 * gib, totalMemoryKiB: 200 * gib }) });
      const history = {};
      const key = className => JSON.stringify([className, identity.component, identity.entry, identity.projects]);
      if (cpuPeak) history[key('cpu-millicores/source-web-export')] = [cpuPeak];
      if (memoryPeak) history[key('source-web-export')] = [memoryPeak];
      const requests = await observedCpuRequests(root, [35, 34], history);
      await (await acquire(root, 10 * gib, t, requests.get(35))).admit();
      await (await acquire(root, 10 * gib, t, requests.get(34))).admit();
      const before = await requestAdmissionSample(root);
      assert.equal(before.unreservedCpuCores, 39);
      assert.equal(before.reservedCpuCores, 69);
      const env = override === undefined ? {} : { HAPPIER_STACK_EXPO_EXPORT_MAX_WORKERS: override };
      let passedBound;
      let chargedCores;
      let activeCount;
      const result = await runAdmittedTask({ ...identity, root, floorKiB: 32 * gib, machine: 'fixture',
        repoDir: root, cacheBaseDir: root, env, noWait: true }, async acquiredEnv => {
        const args = sourceWebExportArgs(acquiredEnv);
        passedBound = Number(args[args.indexOf('--max-workers') + 1]);
        const during = await requestAdmissionSample(root);
        chargedCores = during.reservedCpuCores - before.reservedCpuCores;
        activeCount = during.activeCount;
        return 0;
      });
      assert.equal(result, 0);
      assert.equal(activeCount, 3);
      assert.equal(passedBound, expectedWorkers);
      assert.equal(chargedCores, passedBound);
    });
  }
});

test('reload preparation fits its esbuild worker grant on an occupied host', linux, async t => {
  const gib = 1024 * 1024;
  const identity = { className: 'source-reload', component: '.', entry: 'node --input-type=module -e', projects: [] };
  const key = className => JSON.stringify([className, identity.component, identity.entry, identity.projects]);
  for (const { name, occupied, inherited, expectedWorkers, memoryPeak, cpuPeak } of [
    { name: 'cold', occupied: 69, inherited: '128', expectedWorkers: 3 },
    { name: 'learned identity', occupied: 69, expectedWorkers: 6, memoryPeak: 10.25 * gib, cpuPeak: 4000 },
    { name: 'learned identity under pressure', occupied: 107, expectedWorkers: 1, memoryPeak: 10.25 * gib, cpuPeak: 4000 },
  ]) await t.test(name, async t => {
    const { root } = await fixture(t, { cpuCores: 128, readCpuPressure: () => 20,
      readMemory: () => ({ availableMemoryKiB: 70 * gib, totalMemoryKiB: 200 * gib }) });
    const history = memoryPeak ? { [key('source-reload')]: [memoryPeak], [key('cpu-millicores/source-reload')]: [cpuPeak] } : {};
    const requests = await observedCpuRequests(root, [occupied], history);
    await (await acquire(root, gib, t, requests.get(occupied))).admit();
    const before = await requestAdmissionSample(root);
    assert.equal(before.reservedCpuCores, occupied);
    const coldFloor = HEAVYWEIGHT_COMMAND_RESOURCES['source-reload'].memoryKiB;
    const env = inherited ? { GOMAXPROCS: inherited } : {};
    const result = await runAdmittedTask({ ...identity, entry: 'node --input-type=module -e', root,
      floorKiB: coldFloor, machine: 'fixture', repoDir: root, cacheBaseDir: root, env, noWait: true },
    async acquiredEnv => {
      const work = await requestAdmissionSample(root);
      assert.equal(Number(acquiredEnv.GOMAXPROCS), expectedWorkers);
      assert.equal(work.reservedCpuCores - occupied, expectedWorkers);
      assert.equal(work.reservedMemoryKiB - before.reservedMemoryKiB, memoryPeak ? 10.5 * gib : coldFloor);
      return 0;
    });
    assert.equal(result, 0);
  });
});

test('an unrecorded web export identity uses cold CPU and its related memory history', linux, async t => {
  const gib = 1024 * 1024;
  const { root, broker } = await fixture(t, { readMemory: () => ({ availableMemoryKiB: 100 * gib, totalMemoryKiB: 100 * gib }) });
  const identity = { className: 'source-web-export', component: '.',
    entry: 'node apps/stack/scripts/build/build_source_web_ui.mjs', projects: ['apps/stack'] };
  const key = className => JSON.stringify([className, identity.component, identity.entry, identity.projects]);
  await writeFile(join(root, 'identity-kernel-peaks.json'), JSON.stringify({
    [key('source-web-export')]: [Math.round(16.25 * gib)],
    [key('cpu-millicores/source-web-export')]: [6000],
  }));
  const held = await (await acquire(root, 32 * gib, t, { ...identity, entry: 'node other-export.mjs' })).admit();
  assert.equal(broker.status().reservedMemoryKiB, 16.5 * gib);
  assert.equal(held.admitted.workers, 8);
  assert.equal(held.admitted.cpuCores, 8);
});

for (const resourceClass of ['focused-validation-ui', 'entry-loads']) {
  test(`completed slots attribute ${resourceClass} through the real client beside its disk class`, linux, async t => {
    const { runAdmittedTask } = await import('./admission_client.mjs');
    const diskClasses = [];
    const { root } = await fixture(t, {
      readProcesses: () => new Map([[process.pid, { pid: process.pid, parentPid: 1, rssKiB: 41 }]]),
      admitDisk: request => { diskClasses.push(request.className); return { admitted: true }; },
    });
    const recorded = new Promise(resolve => {
      const watcher = fs.watch(root, (_, name) => {
        if (name === 'completed-slot-memory.jsonl') { watcher.close(); resolve(); }
      });
      t.after(() => watcher.close());
    });
    await runAdmittedTask({ root, className: resourceClass, floorKiB: 20,
      machine: 'fixture', repoDir: root, cacheBaseDir: root, env: {} }, async () => {
      // Another arrival supplies the existing broker event sample while this
      // real client's slot is active; no test-only sampler or history writer.
      const observer = await acquire(root, 1, t, { pid: 999999 });
      await observer.admit();
    });
    await recorded;
    const rows = (await readFile(join(root, 'completed-slot-memory.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].resourceClass, resourceClass);
    assert.equal(rows[0].className, 'validation');
    assert.equal(rows[0].floorKiB, 20);
    assert.equal(rows[0].peakRssKiB, 41);
    assert.deepEqual(diskClasses, ['validation', 'validation']);
  });
}

test('native compiler admission tags completion peaks with canonical projects', { ...linux, timeout: 10_000 }, async t => {
  let child;
  const { renderNativeCommandPolicy } = await import('../dev_targets/remote_commands.mjs');
  const { root } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB: 100 * 1024 * 1024, totalMemoryKiB: 100 * 1024 * 1024 }),
    readProcesses: () => child ? new Map([[child.pid, { pid: child.pid, parentPid: 1, rssKiB: 41 }]]) : new Map(),
  });
  const repo = fileURLToPath(new URL('../../../../../', import.meta.url)).replace(/\/$/, '');
  const launcher = join(root, 'launcher.sh');
  // Substitute only the executable payload/reentry, keeping native policy,
  // admission CLI, client, broker and history writer real.
  await writeFile(launcher, '#!/bin/sh\nshift 2\nexec "$@"\n', { mode: 0o700 });
  const recorded = new Promise(resolve => {
    const watcher = fs.watch(root, (_, name) => {
      if (name === 'completed-slot-memory.jsonl') { watcher.close(); resolve(); }
    });
    t.after(() => watcher.close());
  });
  const script = `${renderNativeCommandPolicy()}
repo_root=$1; invoked_cwd=$1; script_dir=$1/apps/stack/bin; launcher_path=$3
. "$1/apps/stack/scripts/utils/proc/native_process_identity.sh"
. "$1/apps/stack/scripts/utils/proc/native_process_priority.sh"
. "$1/apps/stack/scripts/utils/proc/native_admission_client.sh"
resolve_native_command_policy node scripts/workspaces/runTypeScriptCli.mjs -p packages/brand/tsconfig.json -p packages/agents/tsconfig.json
run_heavyweight_admission "$2" compilation fixture "$4" --input-type=module -e "$5" "$2"
`;
  child = spawn('/bin/sh', ['-c', script, 'compiler-peak', repo, root, launcher, process.execPath,
    'process.stdout.write("ready"); process.stdin.resume();'],
  { env: { ...process.env, HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT: '', HAPPIER_HEAVYWEIGHT_ADMISSION_TOKEN: '' },
    stdio: ['pipe', 'pipe', 'inherit'] });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  const exited = once(child, 'exit');
  await once(child.stdout, 'data', { signal: t.signal });
  // Another caller observes the live compiler slot while its payload is held.
  const observer = await acquire(root, 1, t);
  assert.equal((await observer.next()).kind, 'reserved');
  observer.socket.destroy();
  child.stdin.end();
  assert.deepEqual(await exited, [0, null]);
  await recorded;
  const rows = (await readFile(join(root, 'completed-slot-memory.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].projects, ['packages/brand/tsconfig.json', 'packages/agents/tsconfig.json']);
});

function captureRecoveryClock(t) {
  // Timer scheduling is the OS boundary; broker/socket/resource decisions stay real.
  const active = new Map();
  for (const [schedule, cancel, once] of [
    ['setInterval', 'clearInterval', false], ['setTimeout', 'clearTimeout', true],
  ]) {
    const nativeSchedule = globalThis[schedule];
    const nativeCancel = globalThis[cancel];
    t.mock.method(globalThis, schedule, (callback, milliseconds, ...args) => {
      if (milliseconds !== DEFAULT_FILE_CHANGE_CATCH_UP_MS) return nativeSchedule(callback, milliseconds, ...args);
      const timer = { unref() {} };
      active.set(timer, () => {
        if (once) active.delete(timer);
        return callback();
      });
      return timer;
    });
    t.mock.method(globalThis, cancel, timer => {
      if (!active.delete(timer)) nativeCancel(timer);
    });
  }
  return { active, tick: async () => {
    await Promise.all([...active.values()].map(callback => callback()));
  } };
}

test('a reconnect burst shares one capacity walk and answers sample before another walk', linux, async t => {
  captureRecoveryClock(t);
  let walks = 0;
  const memory = { availableMemoryKiB: 100, totalMemoryKiB: 100 };
  const { root, broker } = await fixture(t, { readMemory: () => memory });
  const holder = await acquire(root, 100, t);
  await holder.admit();
  await broker.close();
  const replacement = createAdmissionBroker({ root, oldLockPath: join(root, 'old-admission.lock'),
    readHostMemory: () => memory,
    sampleResources: ({ slots }) => readAdmissionMemorySample({ slots, readMemory: () => memory,
      readProcesses: () => {
        walks += 1;
        return new Map(Array.from({ length: 1700 }, (_, index) => [index + 2,
          { pid: index + 2, parentPid: 1, pssKiB: 0 }]));
      } }),
  });
  await replacement.start();
  t.after(() => replacement.close());
  const before = walks;
  const started = performance.now();
  const clients = await Promise.all(Array.from({ length: 100 }, () => acquire(root, 50, t)));
  const sample = await request(root, { kind: 'sample' });
  const response = await sample.next();
  sample.socket.destroy();
  console.log(JSON.stringify({ reconnectWaiters: clients.length, processRows: 1700,
    walks: walks - before, timeToFirstAnswerMs: performance.now() - started }));
  assert.equal(response.waitingCount, clients.length);
  assert.ok(walks - before <= 1, 'reconnecting demand shares capacity; it cannot change physical memory');
  assert.ok(response.sampleCount <= 2, 'sample answers after at most the one burst observation');
  memory.availableMemoryKiB = 100;
  clients.forEach(client => client.socket.destroy());
});

test('new work cannot reserve memory from before an unadmitted resident grew', linux, async t => {
  captureRecoveryClock(t);
  let availableMemoryKiB = 40;
  const { root } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB, totalMemoryKiB: 100 }),
  });
  const retained = await acquire(root, 70, t);
  const oldObservation = await requestAdmissionSample(root);
  assert.equal(oldObservation.waitingCount, 1);
  assert.equal(oldObservation.unreservedMemoryKiB, 40);

  // The host measurement already subtracts non-broker resident pages.
  // This resident grows without releasing a slot or sending a broker event.
  availableMemoryKiB = 5;
  const next = await acquire(root, 20, t, { noWait: true });
  const outcome = await next.next();
  assert.equal(outcome.kind, 'refused');
  assert.equal(outcome.reason, 'HSTACK_MEMORY_BUSY');
  assert.equal((await requestAdmissionSample(root)).waitingCount, 1);
  retained.socket.destroy();
});

test('only an actual offer refreshes the sample shared by a burst of memory waiters', linux, async t => {
  captureRecoveryClock(t);
  const { root } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB: 40, totalMemoryKiB: 100 }),
  });
  const head = await acquire(root, 70, t);
  const before = await requestAdmissionSample(root);

  const reconnects = await Promise.all(Array.from({ length: 8 }, (_, index) =>
    acquire(root, 60, t, { arrivedAt: Date.now() - 100 - index })));
  const blocked = await requestAdmissionSample(root);
  assert.equal(blocked.waitingCount, reconnects.length + 1);
  assert.equal(blocked.sampleCount, before.sampleCount);

  const offer = await acquire(root, 20, t);
  assert.equal((await offer.next()).kind, 'reserved');
  assert.equal((await requestAdmissionSample(root)).sampleCount, blocked.sampleCount + 1);
  offer.socket.destroy();
  head.socket.destroy();
  reconnects.forEach(client => client.socket.destroy());
});

test('broker replacement orders reconnecting waiters by their original arrival', linux, async t => {
  const clock = captureRecoveryClock(t);
  let availableMemoryKiB = 0;
  const { root, broker, memoryReaders } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB, totalMemoryKiB: 100 }),
  });
  await acquire(root, 70, t, { arrivedAt: 10 });
  await acquire(root, 70, t, { arrivedAt: 20 });
  const initial = await request(root, { kind: 'sample' });
  assert.equal((await initial.next()).waitingCount, 2);
  initial.socket.destroy();
  await broker.close();
  const replacement = createAdmissionBroker({ root, oldLockPath: join(root, 'old-admission.lock'), ...memoryReaders });
  await replacement.start();
  t.after(() => replacement.close());
  const younger = await acquire(root, 70, t, { arrivedAt: 20 });
  const older = await acquire(root, 70, t, { arrivedAt: 10 });
  const barrier = await request(root, { kind: 'sample' });
  assert.equal((await barrier.next()).waitingCount, 2);
  barrier.socket.destroy();
  availableMemoryKiB = 70;
  await clock.tick();
  const first = await Promise.race([
    older.next().then(response => ({ waiter: 'older', response })),
    younger.next().then(response => ({ waiter: 'younger', response })),
  ]);
  assert.equal(first.response.kind, 'reserved');
  assert.equal(first.waiter, 'older');
});

test('broker succession keeps FIFO for real clients that arrived in the same millisecond', linux, async t => {
  let availableMemoryKiB = 0;
  const { root, broker, memoryReaders } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB, totalMemoryKiB: 100 }),
  });
  const queued = [Promise.withResolvers(), Promise.withResolvers()];
  let notices = 0;
  const log = console.error;
  t.mock.method(console, 'error', (message, ...args) => {
    if (typeof message === 'string' && message.includes('waiting for admission')) queued[notices++]?.resolve();
    return log(message, ...args);
  });
  const arrivals = [];
  const firstStarted = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const control = new AbortController();
  const arrivedAt = String(Date.now());
  const waiter = (name, entry) => runAdmittedTask({ root, className: 'validation', floorKiB: 60,
    repoDir: root, component: '.', entry, queueFirst: true, signal: control.signal,
    // These clients use the fixture's 100 KiB host, not the runner's cgroup.
    readJobPeakKiB: () => null,
    env: { HAPPIER_COMMIT_GATE_ARRIVED_AT: arrivedAt } }, async () => {
    arrivals.push(name);
    firstStarted.resolve(name);
    await finish.promise;
    return 0;
  });
  const clients = [];
  t.after(async () => {
    control.abort();
    finish.resolve();
    await Promise.allSettled(clients);
  });
  const olderEntry = 'node original-older.test.mjs';
  const youngerEntry = 'node original-younger.test.mjs';
  clients.push(waiter('older', olderEntry));
  clients[0].catch(queued[0].reject);
  await queued[0].promise;
  clients.push(waiter('younger', youngerEntry));
  clients[1].catch(queued[1].reject);
  await queued[1].promise;

  // Deliver the younger acquire first at the socket boundary, then replay
  // the older request after the successor has put the younger in its queue.
  const nativeWrite = Socket.prototype.write;
  let unblockOlder;
  let youngerQueued = false;
  const reconnected = Promise.withResolvers();
  t.mock.method(Socket.prototype, 'write', function (chunk, ...args) {
    if (typeof chunk !== 'string' || !chunk.startsWith('{')) return nativeWrite.call(this, chunk, ...args);
    const message = JSON.parse(chunk);
    if (!youngerQueued && message.kind === 'acquire' && message.entry === olderEntry) {
      unblockOlder = () => nativeWrite.call(this, chunk, ...args);
      return true;
    }
    const result = nativeWrite.call(this, chunk, ...args);
    if (message.kind === 'queued') {
      // The younger client returns to position one after the older
      // offer. That later notice must not replay the same acquire again.
      if (!youngerQueued && message.waitingCount === 1) {
        youngerQueued = true;
        unblockOlder?.();
      } else if (message.waitingCount === 2) reconnected.resolve();
    }
    return result;
  });

  const lockFd = openSync(join(root, 'broker-start.lock'), 'a', 0o600);
  assert.equal(spawnSync('flock', ['--exclusive', '3'], { stdio: ['ignore', 'ignore', 'ignore', lockFd] }).status, 0);
  await broker.close();
  const successor = createAdmissionBroker({ root, oldLockPath: join(root, 'old-admission.lock'),
    ...memoryReaders, startupLockFd: lockFd, readCpuCapacity: () => 128 });
  t.after(() => successor.close());
  await successor.start();
  await reconnected.promise;
  availableMemoryKiB = 70;
  const sample = await requestAdmissionSample(root);
  assert.equal(sample.activeCount + sample.waitingCount, 2, 'both queued clients survived replacement');
  assert.equal(await firstStarted.promise, 'older', 'first enqueue wins a timestamp tie after reverse reconnect');
  finish.resolve();
  assert.deepEqual(await Promise.all(clients), [0, 0]);
  assert.deepEqual(arrivals, ['older', 'younger']);
});

test('a late reconnect holds capacity when it becomes the waiting head', linux, async t => {
  // P03 ORCH 2026-12-10 14:01 UTC: once a fitting waiter becomes head, new
  // smaller admissions hold rather than backfilling into free memory.
  const { root } = await fixture(t);
  const younger = await acquire(root, 40, t, { arrivedAt: 20 });
  await younger.admit();
  await acquire(root, 70, t, { arrivedAt: 10 });
  const sample = await request(root, { kind: 'sample' });
  assert.equal((await sample.next()).unreservedMemoryKiB, 0);
  sample.socket.destroy();
  const backfill = await acquire(root, 20, t, { arrivedAt: 30, noWait: true });
  assert.equal((await backfill.next()).reason, 'HSTACK_MEMORY_BUSY');
});

test('queue positions advance on existing passes and unchanged waiters stay silent', linux, async t => {
  const clock = captureRecoveryClock(t);
  const notices = [];
  const nativeWrite = Socket.prototype.write;
  // Observe the real transport output, including its owning server socket.
  t.mock.method(Socket.prototype, 'write', function (chunk, ...args) {
    if (typeof chunk === 'string' && chunk.startsWith('{')) {
      const response = JSON.parse(chunk);
      if (response.kind === 'queued') notices.push({ socket: this, response });
    }
    return nativeWrite.call(this, chunk, ...args);
  });
  const { root } = await fixture(t, { readMemory: () => ({ availableMemoryKiB: 0, totalMemoryKiB: 100 }) });
  for (let index = 0; index < 3; index++) {
    await acquire(root, 70, t);
    const barrier = await request(root, { kind: 'sample' });
    await barrier.next();
    barrier.socket.destroy();
  }
  const positions = () => notices.map(({ response }) =>
    [response.queuePosition, response.countAhead, response.waitingCount]);
  assert.deepEqual(positions(), [[1, 0, 1], [2, 1, 2], [3, 2, 3]],
    'each arrival gets its own rank without logging unchanged older ranks');
  const closed = once(notices[0].socket, 'close');
  notices[0].socket.destroy();
  await closed;
  const after = await request(root, { kind: 'sample' });
  await after.next();
  after.socket.destroy();
  assert.deepEqual(positions().slice(3), [[1, 0, 2], [2, 1, 2]],
    'withdrawing the head advances each remaining waiter at the owner');
  await clock.tick();
  await clock.tick();
  assert.equal(notices.length, 5, 'unchanged positions do not produce catch-up log spam');
});

test('later arrivals in the same reload tier never move a waiting daemon back', linux, async t => {
  const notices = [];
  const nativeWrite = Socket.prototype.write;
  // Observe broker progress at the socket boundary; ordering and admission stay real.
  t.mock.method(Socket.prototype, 'write', function (chunk, ...args) {
    if (typeof chunk === 'string' && chunk.startsWith('{')) {
      const response = JSON.parse(chunk);
      if (response.kind === 'queued') notices.push({ socket: this, response });
    }
    return nativeWrite.call(this, chunk, ...args);
  });
  const { root, broker } = await fixture(t);
  const holder = await (await acquire(root, 100, t)).admit();
  const admissionsAhead = 2;
  const reload = { ...priorityIdentity(root, 'producer'), preparesClass: 'source-reload' };
  const ahead = [];
  const barrier = async () => {
    const sample = await request(root, { kind: 'sample' });
    await sample.next();
    sample.socket.destroy();
  };
  for (let index = 0; index < admissionsAhead; index++) {
    ahead.push(await acquire(root, 100, t, reload));
    await barrier();
  }
  const waiter = await acquire(root, 100, t, reload);
  await barrier();
  const waiterSocket = notices.at(-1).socket;
  const positions = () => notices.filter(notice => notice.socket === waiterSocket)
    .map(({ response }) => response.queuePosition);
  assert.deepEqual(positions(), [admissionsAhead + 1]);
  for (let index = 0; index < 3; index++) {
    await acquire(root, 100, t, reload);
    await barrier();
  }
  assert.deepEqual(positions(), [3], 'new ranked work never rewrites the daemon’s queue position');
  let active = holder;
  for (const [index, client] of ahead.entries()) {
    await active.release();
    active = await client.admit();
    await barrier();
    assert.equal(positions().at(-1), admissionsAhead - index,
      'each admission ahead removes exactly one predecessor from the queue');
  }
  assert.deepEqual(positions(), [3, 2, 1]);
  await active.release();
  await waiter.admit();
  assert.equal(broker.status().waitingCount, 3,
    'the original waiter starts before later requests in the same tier');
  assert.equal(broker.status().activeCount, 1, 'the original waiter runs when the head fits');
});

test('a missing slot settles its own request even when the following memory observation fails', linux, async t => {
  // Capture the wire outcome at the OS boundary so a missing refusal fails an
  // assertion instead of leaving this negative regression waiting forever.
  const refusals = [];
  const nativeWrite = Socket.prototype.write;
  t.mock.method(Socket.prototype, 'write', function (chunk, ...args) {
    if (typeof chunk === 'string' && chunk.startsWith('{')) {
      const response = JSON.parse(chunk);
      if (response.kind === 'refused') refusals.push(response);
    }
    return nativeWrite.call(this, chunk, ...args);
  });
  let fail = false;
  const { root, broker } = await fixture(t, {
    readHostMemory: () => ({ hostTotalMemoryKiB: 100 * 1024 * 1024, hostAvailableMemoryKiB: emergencyKiB + 91 }),
    readMemory: () => {
      if (fail) throw Object.assign(new Error('Memory read failed'), { code: 'EIO' });
      return { availableMemoryKiB: 100, totalMemoryKiB: 100 };
    },
  });
  const affected = await acquire(root, 20, t);
  assert.equal((await affected.next()).kind, 'reserved');
  const unrelated = await acquire(root, 90, t);
  const barrier = await request(root, { kind: 'sample' });
  await barrier.next();
  barrier.socket.destroy();
  fail = true;
  affected.socket.write(JSON.stringify({ kind: 'ready' }) + '\n');
  const after = await request(root, { kind: 'sample' });
  await after.next();
  after.socket.destroy();
  assert.equal(broker.status().waitingCount, 1, 'a vanished slot must not leave its request stranded after resampling fails');
  assert.equal(refusals.some(response => response.reason === 'HSTACK_SLOT_UNAVAILABLE'), true,
    'the vanished-slot request must settle before fallible resampling');
  assert.equal((await affected.next()).reason, 'HSTACK_SLOT_UNAVAILABLE');
  fail = false;
  const wake = await acquire(root, 1, t);
  await unrelated.admit();
  await wake.admit();
});

test('a resource observation failure settles only its waiter without leaving a phantom reservation', linux, async t => {
  const clock = captureRecoveryClock(t);
  let availableMemoryKiB = 0;
  let fail = false;
  const { root, broker } = await fixture(t, { readMemory: () => ({ availableMemoryKiB, totalMemoryKiB: 100 }) });
  const lock = { path: join(root, 'fault.lock') };
  const nativeRead = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (path, ...args) => {
    if (fail && path === lock.path) throw Object.assign(new Error('Resource read failed'), { code: 'EIO' });
    return nativeRead(path, ...args);
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const affected = await acquire(root, 70, t, { locks: [lock] });
  const unaffected = await acquire(root, 40, t);
  const barrier = await request(root, { kind: 'sample' });
  await barrier.next();
  barrier.socket.destroy();
  fail = true;
  availableMemoryKiB = 100;
  await clock.tick();
  assert.equal(broker.status().reservedMemoryKiB, 40, 'the failing snapshot must not leave an unoffered slot or block other waiters');
  // Publication-priority notices can precede the failure decision while
  // arrivals revisit this memory waiter; consume the decision itself.
  let refused;
  do { refused = await affected.next(); } while (refused.kind === 'capacity-wait');
  assert.equal(refused.kind, 'refused');
  assert.equal(refused.reason, 'HSTACK_RESOURCE_OBSERVATION_UNAVAILABLE');
  assert.equal(refused.cause, 'EIO');
  await unaffected.admit();
});

test('a disk admission exception refuses only its request without invalidating host memory', linux, async t => {
  const { root, broker } = await fixture(t);
  const holder = await acquire(root, 100, t);
  const held = await holder.admit();
  const older = await acquire(root, 70, t);
  // A broker with an older disk catalog can receive a newly introduced class.
  // Exercise the real disk owner, whose unknown-class check throws before I/O.
  const unsupported = await acquire(root, 1, t, { className: 'fixture-new-class' });
  const barrier = await request(root, { kind: 'sample' });
  await barrier.next();
  barrier.socket.destroy();
  assert.equal(broker.status().waitingCount, 1, 'the failed disk request must settle without consuming unrelated waiters');
  assert.equal(broker.status().availableMemoryKiB, 100, 'a request-specific disk failure must not zero a valid host sample');
  const refused = await unsupported.next();
  assert.equal(refused.kind, 'refused');
  assert.equal(refused.reason, 'HSTACK_ADMISSION_UNAVAILABLE');
  assert.equal(refused.cause, 'Error');
  await held.release();
  await older.admit();
});

test('a failed memory pass retains oldest-first waiters and recovers on the existing catch-up', linux, async t => {
  const clock = captureRecoveryClock(t);
  let availableMemoryKiB = 0;
  let fail = false;
  const { root, broker } = await fixture(t, { readMemory: () => {
    if (fail) throw Object.assign(new Error('Memory read failed'), { code: 'EIO' });
    return { availableMemoryKiB, totalMemoryKiB: 100 };
  } });
  const older = await acquire(root, 70, t);
  const younger = await acquire(root, 40, t);
  const barrier = async () => {
    const reader = await request(root, { kind: 'sample' });
    await reader.next();
    reader.socket.destroy();
  };
  await barrier();
  assert.equal(broker.status().waitingCount, 2);
  fail = true;
  await clock.tick();
  assert.equal(broker.status().waitingCount, 2, 'an observation failure must not consume queued requests');
  assert.equal(broker.status().unreservedMemoryKiB, 0, 'failed observations cannot authorize from stale capacity');
  assert.equal(clock.active.size, 1, 'the existing catch-up must remain armed after a failed pass');
  assert.equal(broker.status().lastFailure?.code, 'EIO');
  assert.match(broker.status().lastFailure?.source ?? '', /^admission_broker\.test\.mjs:\d+:\d+$/);
  assert.doesNotMatch(JSON.stringify(broker.status().lastFailure), /Memory read failed/);
  fail = false;
  availableMemoryKiB = 100;
  await clock.tick();
  const held = await older.admit();
  assert.equal(broker.status().lastFailure?.code, 'EIO', 'recovery must retain the failure evidence');
  assert.equal(broker.status().waitingCount, 1, 'younger work cannot displace the head reservation');
  assert.equal(broker.status().reservedMemoryKiB, 70);
  await held.release();
  await younger.admit();
});

test('queued filesystem notifications share one resource snapshot and still wake on release', linux, async t => {
  captureRecoveryClock(t);
  const { root, broker } = await fixture(t);
  let notify;
  let scans = 0;
  const readdir = fs.readdirSync;
  // Filesystem notifications and reads are the OS boundary. Resource identity,
  // publication priority, broker admission and the client handshake stay real.
  t.mock.method(fs, 'watch', (_directory, callback) => {
    notify = callback;
    return Object.assign(new EventEmitter(), { close() {} });
  });
  t.mock.method(fs, 'readdirSync', (path, ...args) => {
    if (path === root) scans += 1;
    return readdir(path, ...args);
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const locks = [{ path: join(root, 'publication.lock') }];
  const priority = createWorkspaceBundleLockPriorityScope({ resources: locks });
  priority.activate();
  t.after(() => priority.dispose());
  const blocked = await acquire(root, 10, t, { locks });
  assert.equal((await blocked.next()).kind, 'reserved');
  assert.equal((await tryWorkspaceBuildResources({ locks })).acquired, false);
  blocked.socket.write(JSON.stringify({ kind: 'resources-busy' }) + '\n');
  const barrier = async () => {
    const reader = await request(root, { kind: 'sample' });
    await reader.next();
    reader.socket.destroy();
  };
  await barrier();
  const audit = await requestAdmissionSample(root, { kind: 'sample', includeQueue: true });
  assert.deepEqual(audit.queue.waiting.map(row => row.waitCheck), ['workspace-blocked'],
    'priority contention does not occupy every publication alternative');
  scans = 0;
  for (let index = 0; index < 40; index += 1) {
    notify('change', 'publication.lock');
    // Node drains microtasks between native watcher callbacks in one poll batch.
    await Promise.resolve();
  }
  await new Promise(setImmediate);
  await barrier();
  assert.equal(scans, 1, 'queued notifications must not multiply unchanged resource scans');
  assert.equal(broker.status().activeCount, 0);
  priority.dispose();
  notify('rename', 'publication.lock');
  const held = await blocked.admit();
  assert.equal(broker.status().activeCount, 1, 'a real release must still admit the retained waiter');
  await held.release();
});

test('priority churn cannot reoffer a waiter while all of its workspaces are held', { ...linux, timeout: 5000 }, async t => {
  captureRecoveryClock(t);
  const cleanups = [];
  t.after(() => Promise.all(cleanups.map(cleanup => cleanup())));
  const { root, broker } = await fixture(t);
  let notify;
  const readdir = fs.readdirSync;
  let priorityScans = 0;
  t.mock.method(fs, 'watch', (_directory, callback) => {
    notify = callback;
    return Object.assign(new EventEmitter(), { close() {} });
  });
  t.mock.method(fs, 'readdirSync', (path, ...args) => {
    if (path === root) priorityScans += 1;
    return readdir(path, ...args);
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });

  const locks = [{ path: join(root, 'workspace-1.lock'), alternativePaths: [join(root, 'workspace-2.lock')] }];
  const first = await tryWorkspaceBuildResources({ locks: [{ path: locks[0].path }] });
  cleanups.push(() => first.release());
  const second = await tryWorkspaceBuildResources({ locks: [{ path: locks[0].alternativePaths[0] }] });
  cleanups.push(() => second.release());
  assert.equal(first.acquired && second.acquired, true);
  const waiter = await acquire(root, 10, t, { locks });
  assert.equal((await waiter.next()).kind, 'reserved');
  waiter.socket.write(JSON.stringify({ kind: 'resources-busy' }) + '\n');
  await requestAdmissionSample(root);
  assert.equal(broker.status().activeCount, 0);

  const priority = createWorkspaceBundleLockPriorityScope({ resources: [{ path: locks[0].path }] });
  priority.activate();
  cleanups.push(() => priority.dispose());
  const priorityIndex = readdir(root).find(name => name.startsWith('workspace-1.lock.priority-waiter-'));
  assert.ok(priorityIndex);
  priorityScans = 0;
  notify('change', priorityIndex);
  await new Promise(setImmediate);
  const held = await requestAdmissionSample(root);
  assert.equal(held.activeCount, 0, 'a preference change cannot make a held workspace usable');
  assert.equal(held.waitingCount, 1);
  assert.equal(priorityScans, 0, 'a preference notification needs no directory scan while every alternative is held');

  priority.dispose();
  await second.release();
  notify('rename', 'workspace-2.lock');
  const started = await waiter.admit();
  await started.release();
});

test('the head floor survives a stream of small jobs, holding spare memory with no idle observations', linux, async t => {
  // P03 ORCH 2026-12-10 14:01 UTC: superseded Nov-2026 spare-memory backfill;
  // once the fitting head waits, smaller arrivals hold until the head starts.
  const { root, broker } = await fixture(t);
  const first = await acquire(root, 40, t);
  const held = await first.admit();
  const second = await acquire(root, 40, t);
  const alsoHeld = await second.admit();
  const large = await acquire(root, 70, t, { arrivedAt: Date.now() - headReservationDelayMs });
  const small = await acquire(root, 20, t);
  const placement = await request(root, { kind: 'sample' });
  await placement.next();
  placement.socket.destroy();
  assert.equal(broker.status().activeCount, 2, 'smaller follower must wait while the fitting head waits');
  assert.equal(broker.status().waitingCount, 2);
  const audited = await requestAdmissionSample(root, { kind: 'sample', includeQueue: true });
  assert.deepEqual(audited.queue.waiting.map(row => row.waitCheck), ['memory-budget', 'protected-turn']);
  const assertNoBackfill = async () => {
    for (let index = 0; index < 4; index += 1) {
      const arrival = await acquire(root, 20, t, { noWait: true });
      assert.equal((await arrival.next()).reason, 'HSTACK_MEMORY_BUSY',
        'new small jobs must not consume memory held for the waiting head');
    }
    assert.equal(broker.status().waitingCount, 2,
      'the head retains its position while smaller jobs stay queued');
  };
  await assertNoBackfill();
  const placementSample = await request(root, { kind: 'sample' });
  assert.equal((await placementSample.next()).unreservedMemoryKiB, 0,
    'placement must not advertise memory covered by the waiting head floor');
  placementSample.socket.destroy();
  const samples = broker.status().sampleCount;
  for (let index = 0; index < 20; index += 1) {
    const client = await request(root, { kind: 'sample' });
    assert.equal((await client.next()).sampleCount, samples);
    client.socket.destroy();
  }
  assert.equal(broker.status().sampleCount, samples);
  await held.release();
  await assertNoBackfill();
  assert.equal(broker.status().reservedMemoryKiB, 40);
  await alsoHeld.release();
  const admittedLarge = await large.admit();
  const admittedSmall = await small.admit();
  assert.equal(broker.status().reservedMemoryKiB, 90);
  await admittedLarge.release();
  await admittedSmall.release();
});

for (const resource of ['memory', 'CPU']) test(`an overdue ${resource} head lends its window only to jobs that end before it starts`, linux, async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const { root } = await fixture(t, { cpuCores: 7, readCpuPressure: () => 0 });
  const identity = { resourceClass: 'focused-validation', component: '.', entry: 'node short.test.mjs',
    projects: ['.'], floorKiB: 10, autoHostMemoryFloorKiB: 0 };
  const durationKey = JSON.stringify([identity.resourceClass, identity.component, identity.entry, identity.projects]);
  await writeFile(join(root, 'identity-durations.json'), JSON.stringify({ [durationKey]: [500] }));
  const timed = p99DurationMs => ({ durationClass: 'targeted-validation', p99DurationMs });
  const cpuBlocked = resource === 'CPU';
  await (await acquire(root, 40, t, { ...timed(100_000), cpuCost: 2 })).admit();
  const ending = await (await acquire(root, 20, t, { ...timed(1_000), cpuCost: 3 })).admit();
  const head = await acquire(root, cpuBlocked ? 20 : 50, t, {
    arrivedAt: now - headReservationDelayMs, cpuCost: cpuBlocked ? 3 : 1,
  });

  const reason = cpuBlocked ? 'HSTACK_CPU_BUSY' : 'HSTACK_MEMORY_BUSY';
  const long = await acquire(root, 10, t, { ...timed(5_000), cpuCost: 1, noWait: true });
  assert.equal((await long.next()).reason, reason, 'a job outliving the head window must wait');
  const placement = await requestAdmissionSample(root, { kind: 'sample', identity });
  const short = await acquire(root, 10, t, { ...timed(500), cpuCost: 1, noWait: true,
    ...identity, className: identity.resourceClass });
  const shortSlot = await short.admit();
  assert.equal(shortSlot.reserved.backfill.headStartInMs, 1_000);
  assert.equal(placement.expectedStartMs, 0, 'a named sample should recognize the same timed fit as the real grant');

  now += 1_000;
  const late = await acquire(root, 1, t, { ...timed(1), cpuCost: 1, noWait: true });
  assert.equal((await late.next()).reason, reason, 'the window closes even if the holder and backfill overrun');
  await ending.release();
  await head.admit();
  assert.equal((await requestAdmissionSample(root)).waitingCount, 0, 'the head starts as soon as its grant fits');
});

test('a queue audit distinguishes a timed backfill that expires during its disk check', linux, async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const { root } = await fixture(t, { cpuCores: 7, readCpuPressure: () => 0,
    admitDisk: () => ({ admitted: true }),
    checkDisk: ({ className }) => {
      if (className === 'focused-validation') now += 1_000;
      return { admitted: true };
    } });
  const timed = p99DurationMs => ({ durationClass: 'targeted-validation', p99DurationMs });
  const holder = await (await acquire(root, 40, t, { ...timed(100_000), cpuCost: 2 })).admit();
  const ending = await (await acquire(root, 20, t, { ...timed(1_000), cpuCost: 3 })).admit();
  const head = await acquire(root, 20, t, { arrivedAt: now - headReservationDelayMs, cpuCost: 3 });
  const follower = await acquire(root, 10, t, { className: 'focused-validation', ...timed(500), cpuCost: 1 });
  const audited = await requestAdmissionSample(root, { kind: 'sample', includeQueue: true });
  assert.equal(audited.activeCount, 2);
  assert.deepEqual(audited.queue.waiting.map(row => row.waitCheck), ['cpu', 'timed-backfill']);
  await ending.release();
  const granted = await head.admit();
  await granted.release();
  await (await follower.admit()).release();
  await holder.release();
});

for (const [mode, title, timed = false] of [
  ['priority', 'a nominated capacity watch protects an achievable head of 7 GiB on queue-first refusal'],
  ['aged', 'a nominated capacity watch protects an achievable head of 7 GiB when its waiting age elapses'],
  ['ordinary', 'an ordinary package-dist head of 7 GiB starts before younger 1 GiB refills'],
  ['priority', 'a nominated 7 GiB memory head keeps released capacity from a refill that would outlast its projected start', true],
  ['ordinary', 'an overdue 7 GiB memory head keeps released capacity from a refill that would outlast its projected start', true],
]) {
  test(title, linux, async t => {
    const gib = 1024 * 1024;
    const headMemoryKiB = 7 * gib;
    const { root, broker } = await fixture(t, { cpuCores: 32, readCpuPressure: () => 0,
      readMemory: () => ({ availableMemoryKiB: headMemoryKiB, totalMemoryKiB: headMemoryKiB }),
      admitDisk: () => ({ admitted: true }), checkDisk: () => ({ admitted: true }) });
    const timing = p99DurationMs => timed ? { durationClass: 'validation', p99DurationMs } : {};
    const acquireRefill = () => acquire(root, gib, t, { noWait: true, cpuCost: 1, ...timing(90_000) });
    const holders = [];
    for (let index = 0; index < 7; index += 1) {
      holders.push(await (await acquire(root, gib, t, { cpuCost: 1, ...timing(60_000) })).admit());
    }
    let watch;
    let baseline;
    if (mode !== 'ordinary') {
      watch = await request(root, { kind: 'watch', capacity: true });
      t.after(() => watch.socket.destroy());
      baseline = await watch.next();
    }
    const arrival = Date.now();
    let elapsed = 0;
    const now = Date.now.bind(Date);
    t.mock.method(Date, 'now', () => now() + elapsed);
    const offerHead = () => acquire(root, headMemoryKiB, t, {
      className: 'package-dist', cpuCost: 1,
      arrivedAt: mode === 'ordinary' ? arrival - 2 * headReservationDelayMs : arrival,
      queueFirst: mode === 'priority', noWait: Boolean(watch),
      ...(watch && { capacityWatchId: baseline.capacityWatchId, capacityHeadId: 'old-package-dist' }),
    });
    const original = await offerHead();
    let refusal;
    if (watch) {
      refusal = await original.next();
      assert.equal(refusal.kind, 'refused');
      assert.equal(refusal.preGrant, true);
      assert.equal(refusal.capacityWatchArmed, true);
    } else {
      const queued = await requestAdmissionSample(root);
      assert.equal(queued.waitingCount, 1);
      assert.equal(queued.head?.className, 'package-dist');
      assert.equal(queued.head?.minimumFloorKiB, headMemoryKiB);
    }
    if (mode === 'aged') {
      await holders[0].release();
      await requestAdmissionSample(root);
      holders[0] = await (await acquireRefill()).admit();
      elapsed = headReservationDelayMs + 1_000;
    }

    for (const holder of holders.slice(0, -1)) {
      await holder.release();
      await requestAdmissionSample(root);
      const later = await (await acquireRefill()).next();
      assert.equal(later.kind, 'refused', 'younger 1 GiB refills must not consume the protected head releases');
      assert.equal(later.reason, 'HSTACK_MEMORY_BUSY');
    }
    assert.equal(broker.status().activeCount, 1, 'a retained head owns no slot');
    await holders.at(-1).release();
    await requestAdmissionSample(root);
    if (watch) {
      assert.equal(baseline.capacityHeadSupported, true);
      assert.equal((await watch.next()).capacityReason, 'memory');
      const late = await (await acquireRefill()).next();
      assert.equal(late.kind, 'refused', 'the real reoffer gets the first chance after the edge');
      assert.equal(refusal.capacityHeadHeld, true);
      if (mode === 'priority' && !timed) {
        const awaiting = await requestAdmissionSample(root, { kind: 'sample', includeQueue: true });
        assert.equal(awaiting.activeCount, 0, 'an edge alone still owns no grant');
        assert.deepEqual(awaiting.queue.waiting.map(({ arrivedAt, queueFirst, waitCheck }) =>
          ({ arrivedAt, queueFirst, waitCheck })), [{ arrivedAt: arrival, queueFirst: true, waitCheck: 'awaiting-reacquire' }]);
      }
    }
    const selected = watch ? await offerHead() : original;
    const admittedHead = await selected.admit();
    assert.equal(admittedHead.admitted.floorKiB, headMemoryKiB);
    assert.equal(broker.status().reservedMemoryKiB, headMemoryKiB);
    await admittedHead.release();
    await requestAdmissionSample(root);
    const later = await (await acquireRefill()).admit();
    assert.equal(later.admitted.floorKiB, gib);
    await later.release();
  });
}

test('withdrawing or disconnecting the nominated watch releases its head; other watches do not hold', linux, async t => {
  for (const release of ['withdraw', 'disconnect', 'ordinary watch']) {
    const { root, broker } = await fixture(t, { cpuCores: 32, readCpuPressure: () => 0 });
    const holder = await (await acquire(root, 70, t, { cpuCost: 1 })).admit();
    const watch = await request(root, { kind: 'watch', capacity: true });
    t.after(() => watch.socket.destroy());
    const { capacityWatchId } = await watch.next();
    const capacityHeadId = 'cancellable-head';
    const older = await acquire(root, 50, t, { noWait: true, capacityWatchId,
      ...(release !== 'ordinary watch' && { capacityHeadId }),
      arrivedAt: Date.now() - 2 * headReservationDelayMs, cpuCost: 1 });
    const refusal = await older.next();
    assert.equal(refusal.kind, 'refused');
    assert.equal(refusal.capacityHeadHeld === true, release !== 'ordinary watch');
    const smaller = () => acquire(root, 20, t, { noWait: true, cpuCost: 1 });
    if (release !== 'ordinary watch') {
      assert.equal((await (await smaller()).next()).kind, 'refused');
      if (release === 'withdraw') {
        watch.socket.write(JSON.stringify({ kind: 'drop-capacity-head', capacityHeadId }) + '\n');
      } else {
        const closed = once(watch.socket, 'close');
        watch.socket.destroy();
        await closed;
      }
      await requestAdmissionSample(root);
    }
    const admitted = await (await smaller()).admit();
    assert.equal(broker.status().activeCount, 2);
    await admitted.release();
    await holder.release();
  }
});

test('named watch retains an actual no-wait refusal behind a protected ordinary turn', { ...linux, timeout: 5000 }, async t => {
  const clock = captureRecoveryClock(t);
  const { root } = await fixture(t, { cpuCores: 7, readCpuPressure: () => 0 });
  const timed = p99DurationMs => ({ durationClass: 'targeted-validation', p99DurationMs });
  const long = await (await acquire(root, 40, t, { ...timed(100_000), cpuCost: 2 })).admit();
  const ending = await (await acquire(root, 20, t, { ...timed(1_000), cpuCost: 3 })).admit();
  const head = await acquire(root, 50, t, { arrivedAt: Date.now() - headReservationDelayMs, cpuCost: 1 });
  const watch = await request(root, { kind: 'watch', capacity: true });
  t.after(() => watch.socket.destroy());
  const { capacityWatchId } = await watch.next();
  let earlyEdge = false;
  const edge = watch.next().then(value => { earlyEdge = true; return value; });
  const attempt = () => acquire(root, 10, t, { ...timed(5_000), cpuCost: 1, noWait: true, capacityWatchId,
    className: 'validation', resourceClass: 'focused-validation-ui', component: 'apps/ui', entry: 'vitest' });
  const initial = await requestAdmissionSample(root);
  assert.equal(initial.availableMemoryKiB, 100);
  const refusal = await (await attempt()).next();
  assert.equal(refusal.reason, 'HSTACK_MEMORY_BUSY');
  await clock.tick();
  const same = await (await attempt()).next();
  assert.equal(same.reason, refusal.reason);
  assert.equal(refusal.capacityWatchArmed, true);
  assert.equal(same.capacityWatchArmed, true);
  assert.equal(earlyEdge, false);
  await ending.release();
  const runningHead = await head.admit();
  assert.equal((await edge).capacityReason, refusal.capacityReason);
  const started = await (await attempt()).admit();
  await started.release();
  await runningHead.release();
  await long.release();
});

test('windows2-linux: an overdue head behind a known long holder lends memory only to jobs that end first', linux, async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const { root } = await fixture(t, { readMemory: () => ({ availableMemoryKiB: 40, totalMemoryKiB: 40 }) });
  const batch = { className: 'package-dist', component: '.', entry: 'node scripts/workspaces/ensureWorkspacePackagesBuilt.mjs', projects: ['.'] };
  const hours = 3_600_000;
  const earlier = await (await acquire(root, 21, t, batch)).admit();
  now += 2 * hours;
  await earlier.report({ kind: 'slot-completed', status: 0 });
  await earlier.release();
  while ((await requestAdmissionSample(root)).activeCount) await new Promise(resolve => setImmediate(resolve));
  const timed = p99DurationMs => ({ durationClass: 'targeted-validation', p99DurationMs });
  const holder = await (await acquire(root, 21, t, batch)).admit();
  now += 2 * hours - 1_200_000;
  const pledger = await (await acquire(root, 18, t, timed(1_000))).admit();
  const head = await acquire(root, 21, t, { className: 'package-dist', arrivedAt: now - headReservationDelayMs });
  await pledger.release();
  assert.equal((await requestAdmissionSample(root)).head.reservationKiB, 21, 'the waiting head holds its full floor');
  const untimed = await acquire(root, 2, t, { noWait: true });
  assert.equal((await untimed.next()).reason, 'HSTACK_MEMORY_BUSY');
  const outliving = await acquire(root, 2, t, { ...timed(3 * hours), noWait: true });
  assert.equal((await outliving.next()).reason, 'HSTACK_MEMORY_BUSY');
  for (const floorKiB of [2, 6, 10]) {
    await (await (await acquire(root, floorKiB, t, { ...timed(404_000), noWait: true })).admit()).release();
  }
  now += 1_200_000;
  await holder.report({ kind: 'slot-completed', status: 0 });
  await holder.release();
  await head.admit();
  assert.equal((await requestAdmissionSample(root)).waitingCount, 0, 'the head starts when the holder ends');
});

for (const [resource, learnedMs] of [
  ['memory', 500], ['memory', 1_500], ['CPU', 500], ['CPU', 1_500],
]) test(`queued backfill behind a ${resource} head after a sibling’s ${learnedMs} ms success`, linux, async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const { root } = await fixture(t, { cpuCores: 4, readCpuPressure: () => 0 });
  const batch = { className: 'package-dist', component: '.', entry: 'node scripts/workspaces/ensureWorkspacePackagesBuilt.mjs', projects: ['.'], cpuCost: 1 };
  const outlivesHead = learnedMs > 1_000;
  if (outlivesHead) {
    const key = JSON.stringify([batch.className, batch.component, batch.entry, batch.projects]);
    await writeFile(join(root, 'identity-durations.json'), JSON.stringify({ [key]: [500] }));
  }
  const holder = await (await acquire(root, 60, t, { durationClass: 'validation', p99DurationMs: learnedMs + 1_000, cpuCost: 2 })).admit();
  const sibling = await (await acquire(root, 40, t, batch)).admit();
  const cpuOnly = resource === 'CPU';
  const head = await acquire(root, cpuOnly ? 20 : 75, t, { arrivedAt: now - headReservationDelayMs, cpuCost: cpuOnly ? 3 : 1 });
  const retained = await acquire(root, 10, t, batch);
  const explicit = await acquire(root, 20, t, { ...batch, durationClass: 'package-dist', p99DurationMs: outlivesHead ? 500 : 1_500 });
  assert.equal((await requestAdmissionSample(root)).waitingCount, 3);

  now += learnedMs;
  await sibling.report({ kind: 'slot-completed', status: 0 });
  await sibling.release();
  const after = await requestAdmissionSample(root);
  assert.equal(after.backfillCount, 1, 'only the 500 ms job can finish within the remaining second');
  assert.equal(after.reservedMemoryKiB, 60 + (outlivesHead ? 20 : 10));
  const short = await (outlivesHead ? explicit : retained).admit();
  assert.equal(short.reserved.backfill.headStartInMs, 1_000);
  await short.release();
  await holder.release();
  await (await head.admit()).release();
  await (await (outlivesHead ? retained : explicit).admit()).release();
});

test('a returned workspace offer uses the sibling duration learned before resources-busy', linux, async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const { root } = await fixture(t, { cpuCores: 4, readCpuPressure: () => 0 });
  const batch = { className: 'package-dist', component: '.', entry: 'node scripts/workspaces/ensureWorkspacePackagesBuilt.mjs', projects: ['.'], cpuCost: 1 };
  const key = JSON.stringify([batch.className, batch.component, batch.entry, batch.projects]);
  await writeFile(join(root, 'identity-durations.json'), JSON.stringify({ [key]: [500] }));
  const locks = [{ path: join(root, 'batch.lock'), kind: 'workspace' }];
  const lock = await tryWorkspaceBuildResources({ locks });
  assert.equal(lock.acquired, true);
  t.after(() => lock.release());
  const holder = await (await acquire(root, 60, t, { durationClass: 'validation', p99DurationMs: 2_500, cpuCost: 2 })).admit();
  const sibling = await (await acquire(root, 30, t, batch)).admit();
  const pending = await acquire(root, 10, t, { ...batch, locks });
  assert.equal((await pending.next()).kind, 'reserved');
  assert.equal((await tryWorkspaceBuildResources({ locks })).acquired, false);
  const head = await acquire(root, 20, t, { arrivedAt: now - headReservationDelayMs, cpuCost: 3 });
  now += 1_500;
  await sibling.report({ kind: 'slot-completed', status: 0 });
  await sibling.release();
  assert.equal((await requestAdmissionSample(root)).activeCount, 2, 'the offer survives its sibling’s release');
  await lock.release();
  pending.socket.write(JSON.stringify({ kind: 'resources-busy' }) + '\n');
  const returned = await requestAdmissionSample(root);
  assert.equal(returned.backfillCount, 0, 'the returned 1,500 ms job cannot fit the remaining second');
  assert.equal(returned.waitingCount, 2);
  await holder.release();
  await (await head.admit()).release();
  await (await pending.admit()).release();
});

test('without projected run times the aged head pledge stays exclusive', linux, async t => {
  const { root } = await fixture(t);
  await (await acquire(root, 40, t)).admit();
  await (await acquire(root, 20, t)).admit();
  const pledger = await (await acquire(root, 30, t)).admit();
  await acquire(root, 50, t, { arrivedAt: Date.now() - headReservationDelayMs });
  await pledger.release();
  const short = await acquire(root, 20, t, { durationClass: 'targeted-validation', p99DurationMs: 1, noWait: true });
  assert.equal((await short.next()).reason, 'HSTACK_MEMORY_BUSY', 'unknown holder end times give no head projection to backfill against');
});

test('the legacy cutover flock applies only to its directory owner', linux, async t => {
  const parent = await mkdtemp('/tmp/ha-cutover-');
  const legacyRoot = join(parent, 'legacy');
  const legacyLock = join(legacyRoot, 'lock');
  const ownerRoot = join(parent, 'owner');
  const foreignRoot = join(parent, 'foreign');
  const lstatSync = fs.lstatSync;
  const owner = createAdmissionBroker({ root: ownerRoot, legacyRoot });
  const foreign = createAdmissionBroker({ root: foreignRoot, legacyRoot });
  t.after(async () => {
    await foreign.close();
    await owner.close();
    await rm(parent, { recursive: true, force: true });
  });

  await owner.start();
  assert.equal(spawnSync('flock', ['-n', legacyLock, '/usr/bin/true']).status, 1);
  await owner.close();

  // Model the other account's private directory without needing root or
  // touching the host's real cutover lock. Opening its fixture lock fails
  // even when the suite runs as root.
  await rm(legacyLock);
  await mkdir(legacyLock);
  const ownership = t.mock.method(fs, 'lstatSync', (path, options) => {
    const info = lstatSync(path, options);
    if (path === legacyRoot) info.uid++;
    return info;
  });
  syncBuiltinESMExports();
  try {
    await foreign.start();
  } finally {
    ownership.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal((await requestAdmissionSample(foreignRoot)).activeCount, 0);
});

test('broker CLI reports the startup cause code and path', linux, async t => {
  const root = await mkdtemp('/tmp/ha-startup-error-');
  t.after(() => rm(root, { recursive: true, force: true }));
  const oldLockPath = join(root, 'old-admission.lock');
  await mkdir(oldLockPath);
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('./admission_broker.mjs', import.meta.url)),
    '--serve', root, `--old-lock-path=${oldLockPath}`], { encoding: 'utf8' });
  assert.equal(result.status, 76);
  const prefix = 'HSTACK_ADMISSION_BROKER_UNAVAILABLE ';
  assert.ok(result.stderr.startsWith(prefix), result.stderr);
  assert.deepEqual(JSON.parse(result.stderr.slice(prefix.length)), { code: 'EISDIR', path: oldLockPath });
});

test('late old launchers cannot acquire their existing flock while the broker runs or after its restart', linux, async t => {
  const { root, broker, memoryReaders } = await fixture(t);
  const oldLockPath = join(root, 'old-admission.lock');
  const attemptOldAdmission = () => spawnSync('flock', ['--nonblock', '--exclusive', oldLockPath, '/bin/true'],
    { stdio: 'ignore' }).status;
  assert.equal(attemptOldAdmission(), 1, 'the broker must exclude a late old launcher for its entire runtime');
  await broker.close();
  assert.equal(attemptOldAdmission(), 0, 'stopping the broker releases the old lock');
  const replacement = createAdmissionBroker({ root, oldLockPath, ...memoryReaders });
  t.after(() => replacement.close());
  await replacement.start();
  assert.equal(attemptOldAdmission(), 1, 'a restarted broker must reacquire the same old lock');
  const owner = await acquire(root, 10, t);
  const held = await owner.admit();
  await held.release();
  await replacement.close();
  assert.equal(attemptOldAdmission(), 0);
});

test('cutover transfers both already-held flock descriptions without reopening the old admission path', linux, async t => {
  const root = await mkdtemp('/tmp/happier-broker-handoff-');
  const oldLockPath = join(root, 'old-admission.lock');
  const startupLockPath = join(root, 'broker-start.lock');
  const barrierFds = new Set([openSync(oldLockPath, 'a', 0o600), openSync(startupLockPath, 'a', 0o600)]);
  const [oldFd, startupFd] = barrierFds;
  const children = new Set();
  t.after(async () => {
    for (const fd of barrierFds) closeSync(fd);
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) {
        const closed = once(child, 'close');
        child.kill('SIGKILL');
        await closed;
      }
    }
    await rm(root, { recursive: true, force: true });
  });
  for (const fd of barrierFds) {
    assert.equal(spawnSync('flock', ['--exclusive', '3'], { stdio: ['ignore', 'ignore', 'ignore', fd] }).status, 0);
  }
  const start = inherited => {
    const child = spawn(process.execPath, [fileURLToPath(new URL('./admission_broker.mjs', import.meta.url)),
      '--serve', root, `--old-lock-path=${oldLockPath}`,
      ...(inherited ? ['--old-lock-fd=3', '--startup-lock-fd=4'] : [])],
    { stdio: inherited ? ['ignore', 'pipe', 'ignore', oldFd, startupFd] : ['ignore', 'pipe', 'ignore'] });
    children.add(child);
    const exited = once(child, 'close');
    const lines = createInterface({ input: child.stdout });
    const ready = Promise.race([
      once(lines, 'line').then(([line]) => assert.equal(line, 'ready')),
      exited.then(() => { throw new Error('Private handoff broker exited before readiness'); }),
    ]).finally(() => lines.close());
    return { child, ready, exited };
  };
  const inherited = start(true);
  await inherited.ready;
  const ordinary = start(false);
  // Closing releases only the barrier's copies, never LOCK_UN on the shared
  // descriptions. The broker keeps the old one and startup has now settled.
  for (const fd of barrierFds) closeSync(fd);
  barrierFds.clear();
  await ordinary.ready;
  assert.equal((await ordinary.exited)[0], 0, 'a competing regular starter must settle through the existing listener');
  assert.equal(spawnSync('flock', ['--nonblock', '--exclusive', startupLockPath, '/bin/true']).status, 0);
  assert.equal(spawnSync('flock', ['--nonblock', '--exclusive', oldLockPath, '/bin/true']).status, 1,
    'a late old launcher must stay excluded after the barrier closes its copies');
  const status = await request(root, { kind: 'sample' });
  assert.ok((await status.next()).totalMemoryKiB > 0, 'the inherited broker must remain usable');
  status.socket.destroy();
  inherited.child.kill('SIGKILL');
  await inherited.exited;
  assert.equal(spawnSync('flock', ['--nonblock', '--exclusive', oldLockPath, '/bin/true']).status, 0,
    'the old path opens only after the broker stops');
});

test('broker restart recovers live kernel slots and closes release them without a PID reaper', linux, async t => {
  const { root, broker, memoryReaders } = await fixture(t);
  const first = await acquire(root, 80, t);
  const held = await first.admit();
  await broker.close();
  const failedRecovery = createAdmissionBroker({ root, oldLockPath: join(root, 'old-admission.lock'), ...memoryReaders });
  const connect = net.createConnection;
  // EMFILE is an OS descriptor-acquisition failure, not evidence that the
  // already-bound job witness disappeared. Keep every broker policy real.
  t.mock.method(net, 'createConnection', (...args) => {
    if (args[0] !== held.slotAddress) return connect(...args);
    const socket = new Socket();
    queueMicrotask(() => socket.emit('error', Object.assign(new Error('descriptor acquisition failed'), { code: 'EMFILE' })));
    return socket;
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(failedRecovery.start(), { code: 'EMFILE' });
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    await failedRecovery.close();
  }
  const replacement = createAdmissionBroker({ root, oldLockPath: join(root, 'old-admission.lock'), ...memoryReaders });
  await replacement.start();
  t.after(() => replacement.close());
  assert.equal(replacement.status().reservedMemoryKiB, 80);
  const queued = await acquire(root, 30, t);
  const check = await request(root, { kind: 'check', floorKiB: 30 });
  assert.equal((await check.next()).kind, 'refused');
  check.socket.destroy();
  await held.release();
  const next = await queued.admit();
  assert.equal(replacement.status().reservedMemoryKiB, 30);
  await next.release();
});

test('a killed holder releases its slot and leaves no slot socket file behind', linux, async t => {
  let availableMemoryKiB = 100;
  const { root, broker } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB, totalMemoryKiB: 100 }),
    readProcesses: () => new Map([[process.pid, { pid: process.pid, parentPid: 1, rssKiB: 41, pssKiB: 41 }]]),
  });
  const client = await acquire(root, 60, t);
  const reserved = await client.next();
  assert.equal(reserved.kind, 'reserved');
  // OS boundary: a SIGKILLed holder never closes (or unlinks) its listener.
  const holder = spawn(process.execPath, ['--input-type=module', '-e',
    `import { createServer } from 'node:net';
    createServer(socket => {
      process.stdin.once('data', () => socket.write('{"kind":"slot-started"}\\n'));
    }).listen(process.argv[1], () => process.stdout.write('listening\\n'));`,
    reserved.slotAddress], { stdio: ['pipe', 'pipe', 'ignore'] });
  const exited = once(holder, 'exit');
  t.after(async () => { holder.kill('SIGKILL'); await exited; });
  await once(holder.stdout, 'data');
  client.socket.write(JSON.stringify({ kind: 'ready', reportsPayloadStart: true }) + '\n');
  const admitted = await client.next();
  assert.equal(admitted.kind, 'admitted');
  // The observer can only fit once the broker samples the started holder.
  availableMemoryKiB = 25;
  holder.stdin.end('start');
  const observer = await acquire(root, 1, t, { pid: 999999 });
  const observed = await observer.next('reserved');
  assert.equal(observed.kind, 'reserved');
  assert.equal(observed.creditedResidentMemoryKiB, 41);
  observer.socket.destroy();
  holder.kill('SIGKILL');
  assert.deepEqual(await exited, [null, 'SIGKILL']);
  while (broker.status().activeCount !== 0) await new Promise(resolve => setImmediate(resolve));
  assert.equal(broker.status().reservedMemoryKiB, 0);
  await assert.rejects(lstat(reserved.slotAddress), { code: 'ENOENT' },
    'a released slot leaves no socket file that a filesystem census could count as held');
  const record = JSON.parse((await readFile(join(root, 'completed-slot-memory.jsonl'), 'utf8')).trim());
  assert.equal(record.peakRssKiB, 41);
  assert.equal(record.executionId, admitted.slotId);
  assert.equal(record.admittedAt, admitted.admittedAt);
  assert.ok(!Object.hasOwn(record, 'exitCode'));
  assert.ok(!Object.hasOwn(record, 'terminalObservedAt'));
});

test('status projects a new arrival\'s start by simulating the queue against achievable capacity', linux, async t => {
  let now = 1_000_000;
  t.mock.method(Date, 'now', () => now);
  const { root } = await fixture(t);
  const durationClass = 'targeted-validation';
  const held = await (await acquire(root, 60, t, { durationClass, p99DurationMs: 1_000 })).admit();
  await acquire(root, 50, t, { durationClass, p99DurationMs: 2_000 });
  await acquire(root, 50, t);
  const sample = await requestAdmissionSample(root);
  // Capacity 100. The slot (60) releases at 1000; both 50-unit waiters start then
  // (2000 and the mean recorded p99 1500 for the waiter without one), filling the
  // host; a new arrival starts at the first of their releases, 1000 + 1500.
  assert.equal(sample.expectedStartMs, 2_500);
  now += 400;
  assert.equal((await requestAdmissionSample(root)).expectedStartMs, 2_100,
    'an admitted slot contributes only its remaining recorded run time; the fill stays the mean recorded p99');
  await held.release();
});

test('the projected start serializes waiters whose floors cannot run together (windows2-linux 2026-11-17)', linux, async t => {
  // INFRA-SWEEP-3: a 21 GiB host with 16 GiB waiters runs them one at a time, yet the
  // area estimate (memory × time / capacity) projected it as the fleet's earliest start.
  let now = 1_000_000;
  t.mock.method(Date, 'now', () => now);
  const { root } = await fixture(t);
  const durationClass = 'targeted-validation';
  const held = await (await acquire(root, 80, t, { durationClass, p99DurationMs: 1_000 })).admit();
  const first = await acquire(root, 80, t, { durationClass, p99DurationMs: 1_000 });
  const second = await acquire(root, 80, t, { durationClass, p99DurationMs: 1_000 });
  // Capacity 100: each 80-unit job runs alone. The second waiter starts when the first
  // ends (2000); a new arrival starts after that, when the second releases (3000).
  assert.equal((await requestAdmissionSample(root)).expectedStartMs, 3_000);
  const snapshot = await requestAdmissionSample(root, { kind: 'sample', includeQueue: true });
  assert.deepEqual(snapshot.queue.waiting.map(({ queuePosition, expectedStartMs, resourceClass }) =>
    ({ queuePosition, expectedStartMs, resourceClass })), [
    { queuePosition: 1, expectedStartMs: 1_000, resourceClass: 'validation' },
    { queuePosition: 2, expectedStartMs: 2_000, resourceClass: 'validation' },
  ]);
  assert.equal((await first.next('queued')).expectedStartMs, 1_000);
  assert.equal((await second.next('queued')).expectedStartMs, 2_000);
  await held.release();
});

test('a placement probe projects its own start after only the waiters its service rank puts ahead', linux, async t => {
  // nl1 2026-12-14 17:50 UTC: placement chose nl1's 112-deep queue over nl3's 42
  // because the projection put a short focused test behind every waiter.
  let now = 1_000_000;
  t.mock.method(Date, 'now', () => now);
  const { root } = await fixture(t);
  const durationClass = 'targeted-validation';
  const held = await (await acquire(root, 60, t, { durationClass, p99DurationMs: 1_000 })).admit();
  await acquire(root, 80, t, { durationClass, p99DurationMs: 1_000 });
  await acquire(root, 80, t, { durationClass, p99DurationMs: 1_000 });
  const probe = resourceClass => requestAdmissionSample(root, { kind: 'sample',
    identity: { resourceClass, component: '.', entry: 'node probe.test.mjs', projects: ['.'], floorKiB: 10 } });
  // Capacity 100. The 80-unit waiters run one at a time from 1000 and 2000. A
  // rank-0 arrival starts once both have started, beside the second with its own
  // 10 units (2000); a focused test outranks them and starts beside the holder now.
  assert.equal((await probe('validation')).expectedStartMs, 2_000);
  assert.equal((await probe('focused-validation')).expectedStartMs, 0);
  assert.equal((await requestAdmissionSample(root)).expectedStartMs, 3_000, 'an unnamed sample keeps the whole queue ahead');
  await held.release();
});

async function samplePlacement(root, identity, env) {
  const client = spawn(process.execPath, [fileURLToPath(new URL('./admission_client.mjs', import.meta.url)),
    '--sample', `--root=${root}`, `--class=${identity.resourceClass}`, `--floor-kib=${identity.floorKiB}`,
    '--identity-arg=node', '--identity-arg=compiler.mjs', '--projects=.'],
  { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'inherit'] });
  const close = once(client, 'close');
  const chunks = [];
  for await (const chunk of client.stdout) chunks.push(chunk);
  assert.equal((await close)[0], 0);
  return JSON.parse(Buffer.concat(chunks).toString());
}

test('S1b does not forecast an immediate compiler grant below the live emergency level', { ...linux, timeout: 10_000 }, async t => {
  const gib = 1024 * 1024;
  const identity = { resourceClass: 'compilation', component: '.', entry: 'node compiler.mjs',
    projects: ['.'], floorKiB: 17 * gib };
  const host = availableGiB => fixture(t, { readCpuPressure: () => 0,
    readMemory: () => ({ availableMemoryKiB: availableGiB * gib, totalMemoryKiB: 80 * gib,
      hostAvailableMemoryKiB: availableGiB * gib, hostTotalMemoryKiB: 80 * gib }),
  });
  const blocked = await host(26);
  const fitting = await host(27);
  const probe = root => samplePlacement(root, identity, { HAPPIER_ADMISSION_SAMPLE_HOST_RESERVE_KIB: String(25 * gib) });
  const offer = root => acquire(root, identity.floorKiB, t, { ...identity, className: 'compilation',
    noWait: true, compilerBudget: { reserveKiB: 25 * gib } });

  const tightAnswer = await probe(blocked.root);
  const fittingAnswer = await probe(fitting.root);
  assert.equal(tightAnswer.identityFloorKiB, 17 * gib, 'a cold compile books its class value, without headroom');
  assert.equal(tightAnswer.identityMemoryCapacityFits, true);
  assert.equal(tightAnswer.hostAvailableMemoryKiB, 26 * gib);
  assert.ok(tightAnswer.unreservedMemoryKiB < tightAnswer.identityFloorKiB);
  const refused = await (await offer(blocked.root)).next();
  assert.equal(refused.reason, 'HSTACK_MEMORY_BUSY');
  const granted = await (await offer(fitting.root)).admit();
  assert.equal(granted.reserved.floorKiB, 17 * gib);
  await granted.release();
  assert.equal(fittingAnswer.expectedStartMs, 0);
  assert.equal(tightAnswer.expectedStartMs, null, '26 GiB cannot grant 17 GiB plus the emergency level and no admitted slot can release it');
  assert.equal(fittingAnswer.placementFit, 'ready');
  assert.equal(tightAnswer.placementFit, 'waiting');
});


test('S1b forecasts the release that makes a compiler reservation fit', { ...linux, timeout: 10_000 }, async t => {
  const gib = 1024 * 1024;
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const holderPid = 23000;
  let residentKiB = 0;
  let freeKiB = 49 * gib;
  const { root } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB: freeKiB, totalMemoryKiB: 100 * gib,
      hostAvailableMemoryKiB: freeKiB, hostTotalMemoryKiB: 125 * gib }),
    readSlotWorkingSetKiB: pid => pid === holderPid ? residentKiB : null,
    readCpuPressure: () => 0,
  });
  const held = await (await acquire(root, 20 * gib, t, { className: 'validation', durationClass: 'validation',
    pid: holderPid, p99DurationMs: 2_000 })).start();
  residentKiB = 20 * gib;
  freeKiB = 25 * gib;
  now += 1_000;
  const identity = { resourceClass: 'compilation', component: '.', entry: 'node compiler.mjs',
    projects: ['.'], floorKiB: 17 * gib, compilerBudget: { reserveKiB: 25 * gib } };
  const probe = () => requestAdmissionSample(root, { kind: 'sample', identity });
  const waiting = await probe();
  assert.equal(waiting.hostAvailableMemoryKiB, 25 * gib);
  assert.equal(waiting.achievableHostAvailableMemoryKiB, 45 * gib);
  assert.equal(waiting.expectedStartMs, 1_000);
  assert.equal(waiting.placementFit, 'waiting');

  residentKiB = 0;
  freeKiB = 49 * gib;
  await held.release();
  const ready = await probe();
  assert.equal(ready.expectedStartMs, 0);
  assert.equal(ready.placementFit, 'ready');
});

test('S1b refreshes a quiet worker before reporting a named start', { ...linux, timeout: 10_000 }, async t => {
  const gib = 1024 * 1024;
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  let freeKiB = 49 * gib;
  const { root } = await fixture(t, { readCpuPressure: () => 0,
    readMemory: () => ({ availableMemoryKiB: freeKiB, totalMemoryKiB: 100 * gib,
      hostAvailableMemoryKiB: freeKiB, hostTotalMemoryKiB: 125 * gib }),
  });
  const identity = { resourceClass: 'compilation', component: '.', entry: 'node compiler.mjs',
    projects: ['.'], floorKiB: 17 * gib, compilerBudget: { reserveKiB: 25 * gib } };
  const probe = () => requestAdmissionSample(root, { kind: 'sample', identity });
  assert.equal((await probe()).expectedStartMs, 0);
  // A non-admitted process takes memory while the broker has no resource events.
  freeKiB = 25 * gib;
  now += 1_000;
  const reduced = await probe();
  assert.equal(reduced.hostAvailableMemoryKiB, 25 * gib);
  assert.equal(reduced.expectedStartMs, null);
  assert.equal(reduced.placementFit, 'waiting');
});

test('S1b reports a wait behind an outstanding protected offer', { ...linux, timeout: 10_000 }, async t => {
  const { root } = await fixture(t, { readCpuPressure: () => 0 });
  const held = await acquire(root, 20, t, { queueFirst: true });
  assert.equal((await held.next()).kind, 'reserved');
  const identity = { resourceClass: 'focused-validation', component: '.', entry: 'node focused.test.mjs',
    projects: ['.'], floorKiB: 10, autoHostMemoryFloorKiB: 0 };
  const offer = await acquire(root, identity.floorKiB, t, { ...identity, className: 'focused-validation', noWait: true });
  assert.equal((await offer.next()).reason, 'HSTACK_CPU_BUSY');
  const placement = await requestAdmissionSample(root, { kind: 'sample', identity });
  assert.equal(placement.expectedStartMs, null);
  assert.equal(placement.placementFit, 'waiting');
  held.socket.destroy();
});


test('a named placement sample does not wait behind a workspace-blocked job', { ...linux, timeout: 5_000 }, async t => {
  const { root } = await fixture(t);
  const locks = [{ path: join(root, 'placement-publication.lock'), kind: 'workspace' }];
  const publication = await tryWorkspaceBuildResources({ locks });
  assert.equal(publication.acquired, true);
  const stop = new AbortController();
  const signal = AbortSignal.any([stop.signal, t.signal]);
  const watch = watchAdmissionSamples(root, { signal });
  let settledWaiter;
  try {
    assert.equal((await watch.next()).value.waitingCount, 0);
    const policy = { root, repoDir: root, className: 'validation', cacheBaseDir: '', signal };
    const arrivedAt = Date.now() - 1_000;
    const waitingJob = runAdmittedTask({ ...policy, locks, floorKiB: 90,
      env: { HAPPIER_COMMIT_GATE_ARRIVED_AT: String(arrivedAt) } }, async () => 11);
    settledWaiter = waitingJob.then(status => ({ status }), error => ({ error }));
    let sample;
    do { sample = (await watch.next()).value; } while (sample.waitingCount !== 1 || sample.activeCount !== 0);
    const placement = await samplePlacement(root, { resourceClass: 'validation', floorKiB: 20 }, {
      HAPPIER_COMMIT_GATE_ARRIVED_AT: String(arrivedAt + 1),
      HAPPIER_ADMISSION_SAMPLE_QUEUE_FIRST: '0',
      HAPPIER_ADMISSION_SAMPLE_HOST_RESERVE_KIB: undefined,
    });
    assert.equal(placement.waitingCount, 1, 'the blocked job keeps its queue entry');
    assert.equal(placement.expectedStartMs, 0, 'the blocked job cannot take a slot before this arrival');
    assert.equal(await runAdmittedTask({ ...policy, floorKiB: 20, env: {} }, async () => 12), 12);
    await publication.release();
    assert.deepEqual(await settledWaiter, { status: 11 });
  } finally {
    stop.abort();
    await watch.return();
    await publication.release();
    await settledWaiter;
  }
});

test('a named placement sample carries arrival and queue-first through the admission client', linux, async t => {
  const now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const { root } = await fixture(t);
  const duration = { durationClass: 'targeted-validation', p99DurationMs: 1_000 };
  const held = await (await acquire(root, 80, t, duration)).admit();
  const earlier = now - 60 * 60 * 1_000;
  await acquire(root, 80, t, { ...duration, arrivedAt: earlier + 1_000 });
  await acquire(root, 80, t, { ...duration, arrivedAt: earlier + 2_000, queueFirst: true });
  const probe = async (arrival, first) => (await samplePlacement(root, { resourceClass: 'validation', floorKiB: 80 }, {
    HAPPIER_COMMIT_GATE_ARRIVED_AT: String(arrival),
    HAPPIER_ADMISSION_SAMPLE_QUEUE_FIRST: first,
  })).expectedStartMs;
  // Only one job fits. Carried age wins within a tier, never across queue-first.
  assert.deepEqual([
    await probe(now, '0'), await probe(earlier, '0'),
    await probe(now, '1'), await probe(earlier, '1'),
    await probe('invalid', 'true'),
  ], [3_000, 2_000, 2_000, 1_000, 3_000]);
  assert.equal((await requestAdmissionSample(root)).waitingCount, 2);
  await held.release();
});

test('a placement probe projects its start after CPU frees, not only memory', linux, async t => {
  // nl1 2026-12-14 20:10 UTC: 48 cores, 421 queued cores and 57 GiB achievable
  // projected about the same start as nl3 (128 cores, 124 GiB): the simulation
  // ran nl1's queue as if CPU were unlimited, and focused UI runs piled onto it.
  let now = 1_000_000;
  t.mock.method(Date, 'now', () => now);
  const { root } = await fixture(t, { cpuCores: 3, readCpuPressure: () => 0 });
  const held = await (await acquire(root, 10, t, { className: 'validation', durationClass: 'targeted-validation', p99DurationMs: 1_000 })).admit();
  const probe = await requestAdmissionSample(root, { kind: 'sample',
    identity: { resourceClass: 'validation', component: '.', entry: 'node probe.test.mjs', projects: ['.'], floorKiB: 10 } });
  // Memory (100) holds both at once, but the holder takes all 3 cores until 1000.
  assert.equal(probe.reservedCpuCores, 3);
  assert.equal(probe.expectedStartMs, 1_000);
  await held.release();
});

test('queued notices report the floor the broker reserves, not the client class floor', linux, async t => {
  const gib = 1024 * 1024;
  const notices = [];
  const nativeWrite = Socket.prototype.write;
  t.mock.method(Socket.prototype, 'write', function (chunk, ...args) {
    if (typeof chunk === 'string' && chunk.startsWith('{') && JSON.parse(chunk).kind === 'queued') notices.push(JSON.parse(chunk));
    return nativeWrite.call(this, chunk, ...args);
  });
  const { root } = await fixture(t, { readMemory: () => ({ availableMemoryKiB: 0, totalMemoryKiB: 100 * gib }) });
  const identity = { className: 'compilation', component: '.', entry: 'node scripts/workspaces/commitPackageTypecheck.mjs', projects: ['.'] };
  await writeFile(join(root, 'identity-kernel-peaks.json'), JSON.stringify({
    [JSON.stringify(['compilation', '.', identity.entry, ['.']])]: [Math.round(16.9 * gib)] }));
  await acquire(root, 38 * gib, t, identity);
  const barrier = await request(root, { kind: 'sample' });
  await barrier.next();
  barrier.socket.destroy();
  assert.equal(notices.at(-1)?.floorKiB, 17 * gib, 'the recorded 16.9 GiB peak rounds to a 17 GiB reservation');
});

test('restart discards crash-stale slot sockets while preserving live slots and unrelated files', linux, async t => {
  const { root, broker, memoryReaders } = await fixture(t);
  const held = await (await acquire(root, 80, t)).admit();
  await broker.close();
  const staleAddress = slotAddress(root, process.pid, 90, '00000000-0000-4000-8000-000000000001', 1);
  const stale = spawnSync(process.execPath, ['--input-type=module', '-e',
    'import { createServer } from "node:net"; createServer().listen(process.argv[1], () => process.exit(0));',
    staleAddress], { stdio: 'ignore' });
  assert.equal(stale.status, 0);
  assert.equal((await lstat(staleAddress)).isSocket(), true);
  const unrelated = join(root, 'publication-note');
  await writeFile(unrelated, 'retained');
  const replacement = createAdmissionBroker({ root, oldLockPath: join(root, 'old-admission.lock'), ...memoryReaders });
  t.after(() => replacement.close());
  await replacement.start();
  assert.equal(replacement.status().activeCount, 1);
  assert.equal(replacement.status().reservedMemoryKiB, 80, 'only the live job consumes recovered capacity');
  await assert.rejects(lstat(staleAddress), { code: 'ENOENT' });
  assert.equal(await readFile(unrelated, 'utf8'), 'retained');
  const queued = await acquire(root, 100, t);
  const check = await request(root, { kind: 'check', floorKiB: 100 });
  assert.equal((await check.next()).reason, 'HSTACK_MEMORY_BUSY');
  check.socket.destroy();
  await held.release();
  await queued.admit();
});

test('canonical shell root names are numeric-UID scoped for the owner and another real UID', linux, async t => {
  const root = await mkdtemp('/tmp/happier-root-test-');
  t.after(() => rm(root, { recursive: true, force: true }));
  await chmod(root, 0o755);
  const source = join(root, 'state.sh');
  await writeFile(source, await readFile(new URL('./native_host_admission_state.sh', import.meta.url)), { mode: 0o644 });
  await chmod(source, 0o644);
  // Source the real canonical owner without invoking its resolver or creating
  // either account's actual admission root. The copy is readable by nobody.
  const args = ['-c', 'id -u; . "$1"; printf "%s\\n" "$native_host_admission_root"', 'root-test', source];
  const owner = spawnSync('/bin/sh', args, { encoding: 'utf8' });
  const invocation = otherUserCommand('/bin/sh', args);
  const foreign = spawnSync(invocation[0], invocation[1], { encoding: 'utf8' });
  assert.equal(owner.status, 0);
  assert.equal(foreign.status, 0, 'HSTACK_TEST_OTHER_UID_UNAVAILABLE');
  const [ownerUid, ownerRoot] = owner.stdout.trim().split('\n');
  const [foreignUid, foreignRoot] = foreign.stdout.trim().split('\n');
  assert.equal(Number(ownerUid), process.geteuid());
  assert.notEqual(foreignUid, ownerUid);
  assert.equal(ownerRoot, `/tmp/happier-heavyweight-admission-v3-${ownerUid}`);
  assert.equal(foreignRoot, `/tmp/happier-heavyweight-admission-v3-${foreignUid}`);
});

test('another real UID cannot connect to the broker or bind an owner witness, while the owner admits', linux, async t => {
  const { root } = await fixture(t);
  const probe = String.raw`import errno, json, os, socket, sys
addresses = json.loads(sys.argv[1])
result = {"uid": os.geteuid(), "errors": {}}
for operation, address in addresses.items():
    peer = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    try:
        if operation == "connect": peer.connect(address)
        else: peer.bind(address)
        result["errors"][operation] = None
    except OSError as error:
        result["errors"][operation] = error.errno
    finally:
        peer.close()
print(json.dumps(result))`;
  // Pass the owner's actual addresses; recomputing a UID-scoped name as the
  // other account would test an unrelated endpoint and give false assurance.
  const addresses = JSON.stringify({ connect: brokerAddress(root),
    bind: slotAddress(root, process.pid, 1, '00000000-0000-0000-0000-000000000000') });
  const invocation = otherUserCommand('/usr/bin/python3', ['-c', probe, addresses]);
  const result = spawnSync(invocation[0], invocation[1], { encoding: 'utf8' });
  if (result.error || result.status !== 0) {
    assert.fail('HSTACK_TEST_OTHER_UID_UNAVAILABLE: real other-UID security proof requires the approved noninteractive system-Python runner');
  }
  const observed = JSON.parse(result.stdout);
  assert.notEqual(observed.uid, process.geteuid());
  assert.ok([1, 13].includes(observed.errors.connect), `other UID connect must be EPERM/EACCES, received ${observed.errors.connect}`);
  assert.ok([1, 13].includes(observed.errors.bind), `other UID bind must be EPERM/EACCES, received ${observed.errors.bind}`);
  const guardedOwner = await connectAdmissionBroker(root);
  guardedOwner.destroy();
  const owner = await acquire(root, 10, t);
  const held = await owner.admit();
  await held.release();
});

test('broker and client reject a real foreign-owned root even with a connectable planted socket', linux, async t => {
  const probe = String.raw`import json, os, socket, sys, tempfile
root = tempfile.mkdtemp(prefix="happier-foreign-", dir="/tmp")
address = os.path.join(root, "broker.sock")
peer = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
try:
    os.chmod(root, 0o755)
    peer.bind(address)
    os.chmod(address, 0o777)
    peer.listen()
    print(json.dumps({"root": root, "uid": os.geteuid()}), flush=True)
    sys.stdin.readline()
finally:
    peer.close()
    if os.path.exists(address): os.unlink(address)
    os.rmdir(root)`;
  const invocation = otherUserCommand('/usr/bin/python3', ['-c', probe]);
  const foreign = spawn(invocation[0], invocation[1], { stdio: ['pipe', 'pipe', 'ignore'] });
  const lines = createInterface({ input: foreign.stdout });
  t.after(async () => {
    if (foreign.exitCode === null) {
      const closed = once(foreign, 'close');
      foreign.stdin.end('\n');
      await closed;
    }
    lines.close();
  });
  const ready = await new Promise((resolveReady, reject) => {
    foreign.once('error', reject);
    foreign.once('exit', () => reject(new Error('HSTACK_TEST_OTHER_UID_UNAVAILABLE')));
    lines.once('line', resolveReady);
  });
  const observed = JSON.parse(ready);
  assert.notEqual(observed.uid, process.geteuid());
  assert.equal((await lstat(observed.root)).uid, observed.uid);
  // Prove the endpoint is actually reachable; OS denial from a private
  // foreign root would not exercise the client's own root admission check.
  const unguarded = createConnection(brokerAddress(observed.root));
  await once(unguarded, 'connect');
  unguarded.destroy();
  const broker = createAdmissionBroker({ root: observed.root });
  t.after(() => broker.close());
  await assert.rejects(broker.start(), { code: 'EACCES' });
  await assert.rejects(async () => {
    const connected = await connectAdmissionBroker(observed.root);
    connected.destroy();
  }, { code: 'EACCES' });
});

test('client refuses a same-UID loose root rather than connecting or changing its permissions', linux, async t => {
  const root = await mkdtemp('/tmp/happier-loose-');
  await chmod(root, 0o755);
  const server = createServer(socket => socket.destroy());
  server.listen(brokerAddress(root));
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolveClosed => server.close(resolveClosed));
    await rm(root, { recursive: true, force: true });
  });
  await assert.rejects(async () => {
    const connected = await connectAdmissionBroker(root);
    connected.destroy();
  }, { code: 'EACCES' });
  assert.equal((await lstat(root)).mode & 0o777, 0o755);
});

test('startup replaces a real crash-stale pathname socket under its separate kernel lock', linux, async t => {
  const root = await mkdtemp('/tmp/happier-broker-crash-');
  let broker;
  const child = spawn(process.execPath, [fileURLToPath(new URL('./admission_broker.mjs', import.meta.url)), '--serve', root,
    `--old-lock-path=${join(root, 'old-admission.lock')}`],
    { stdio: ['ignore', 'pipe', 'ignore'] });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const closed = once(child, 'close');
      child.kill('SIGKILL');
      await closed;
    }
    await broker?.close();
    await rm(root, { recursive: true, force: true });
  });
  const lines = createInterface({ input: child.stdout });
  await new Promise((ready, reject) => {
    child.once('error', reject);
    child.once('exit', () => reject(new Error('Private fixture broker exited before readiness')));
    lines.once('line', line => line === 'ready' ? ready() : reject(new Error('Private fixture broker not ready')));
  });
  lines.close();
  const closed = once(child, 'close');
  child.kill('SIGKILL');
  await closed;
  assert.equal((await lstat(brokerAddress(root))).isSocket(), true);
  const readMemory = () => ({ availableMemoryKiB: 100, totalMemoryKiB: 100 });
  broker = createAdmissionBroker({ root, oldLockPath: join(root, 'old-admission.lock'), readHostMemory: readMemory,
    sampleResources: ({ slots }) => readAdmissionMemorySample({ slots, readMemory, readProcesses: () => new Map() }) });
  await broker.start();
  const owner = await acquire(root, 10, t);
  const held = await owner.admit();
  await held.release();
});

test('a control stream EPIPE drops only that client and preserves broker admission', linux, async t => {
  const root = await mkdtemp('/tmp/happier-broker-stream-');
  const program = `
    import assert from 'node:assert/strict';
    import { once } from 'node:events';
    import { createConnection, createServer, Socket } from 'node:net';
    import { createInterface } from 'node:readline';
    import { join } from 'node:path';
    import { brokerAddress, createAdmissionBroker } from ${JSON.stringify(new URL('./admission_broker.mjs', import.meta.url).href)};
    const root = process.argv[1];
    const readMemory = () => ({ availableMemoryKiB: 100, totalMemoryKiB: 100 });
    const broker = createAdmissionBroker({ root, oldLockPath: join(root, 'old-admission.lock'),
      readCpuCapacity: () => 2, readHostMemory: readMemory, sampleResources: readMemory });
    const controls = new Set();
    const servers = new Map();
    const write = Socket.prototype.write;
    async function connect(floorKiB) {
      const socket = createConnection(brokerAddress(root));
      controls.add(socket);
      socket.on('error', () => {});
      await once(socket, 'connect');
      socket.write(JSON.stringify({ kind: 'acquire', className: 'validation', cpuCost: 1, floorKiB,
        pid: process.pid, repoDir: root, locks: [] }) + '\\n');
      return socket;
    }
    async function admit(floorKiB) {
      const socket = await connect(floorKiB);
      const lines = createInterface({ input: socket });
      const iterator = lines[Symbol.asyncIterator]();
      const reserved = JSON.parse((await iterator.next()).value);
      assert.equal(reserved.kind, 'reserved');
      const peers = new Set();
      const server = createServer(peer => { peers.add(peer); peer.on('error', () => {}); });
      servers.set(server, peers);
      server.listen(reserved.slotAddress);
      await once(server, 'listening');
      socket.write(JSON.stringify({ kind: 'ready' }) + '\\n');
      assert.equal(JSON.parse((await iterator.next()).value).kind, 'admitted');
      return socket;
    }
    try {
      await broker.start();
      const existing = await admit(20);
      let injected = false;
      // Inject only the genuine network stream boundary, in this isolated
      // process: the scheduler and control/slot lifetimes remain real.
      Socket.prototype.write = function (chunk, ...args) {
        if (this.server && String(chunk).includes('"kind":"reserved"')) {
          Socket.prototype.write = write;
          injected = true;
          this.destroy(Object.assign(new Error('peer disconnected during response'), { code: 'EPIPE' }));
          return false;
        }
        return write.call(this, chunk, ...args);
      };
      const disconnected = await connect(80);
      await new Promise(resolve => disconnected.once('close', resolve));
      assert.equal(injected, true);
      await admit(80);
      assert.equal(existing.destroyed, false);
      assert.equal(broker.status().activeCount, 2);
      assert.equal(broker.status().reservedMemoryKiB, 100);
    } finally {
      Socket.prototype.write = write;
      for (const socket of controls) socket.destroy();
      for (const [server, peers] of servers) {
        for (const peer of peers) peer.destroy();
        await new Promise(resolve => server.close(resolve));
      }
      await broker.close();
    }
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', program, root],
    { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const closed = once(child, 'close');
      child.kill('SIGKILL');
      await closed;
    }
    await rm(root, { recursive: true, force: true });
  });
  const [code, signal] = await once(child, 'close');
  assert.equal(signal, null, stderr);
  assert.equal(code, 0, stderr);
});


test('measured package floors fit at capacity and queued work resumes after release', linux, async t => {
  const floorKiB = HEAVYWEIGHT_COMMAND_RESOURCES['package-dist'].memoryKiB;
  const capacityKiB = 2 * floorKiB;
  const { root, broker } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB: capacityKiB, totalMemoryKiB: capacityKiB }),
  });
  // Isolate memory from CPU admission: package publishers normally reserve host CPU.
  const options = { className: 'package-dist', cpuCost: 1 };
  const first = await acquire(root, floorKiB, t, options);
  const held = await first.admit();
  const second = await acquire(root, floorKiB, t, options);
  await second.admit();
  const third = await acquire(root, floorKiB, t, options);
  await request(root, { kind: 'sample' }).then(async client => {
    await client.next(); client.socket.destroy();
  });
  assert.equal(broker.status().reservedMemoryKiB, capacityKiB);
  assert.equal(broker.status().waitingCount, 1);
  await held.release();
  const resumed = await third.admit();
  assert.equal(resumed.admitted.floorKiB, floorKiB);
});

test('dynamic measured floor options select the most workers at the largest fitting floor', linux, async t => {
  const { root, broker } = await fixture(t);
  const client = await acquire(root, 120, t, { className: 'compilation', cpuCost: 4, floorOptions: [{ floorKiB: 120, workers: 4 },
    { floorKiB: 90, workers: 2 }, { floorKiB: 90, workers: 3 }, { floorKiB: 60, workers: 1 }] });
  const held = await client.admit();
  assert.equal(held.admitted.floorKiB, 90);
  assert.equal(held.admitted.workers, 3);
  assert.equal(broker.status().reservedMemoryKiB, 90);
  await held.release();
});

test('impossible physical capacity settles with a typed refusal instead of an unwakeable wait', linux, async t => {
  const gibKiB = 1024 * 1024;
  let availableMemoryKiB = 25 * gibKiB;
  const { root, broker } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB, totalMemoryKiB: 25 * gibKiB }),
  });
  const holder = await acquire(root, 20 * gibKiB, t);
  const held = await holder.admit();
  availableMemoryKiB = 16 * gibKiB;
  const client = await request(root, { kind: 'acquire', className: 'compilation', floorKiB: 38 * gibKiB,
    pid: process.pid, repoDir: root, locks: [] });
  t.after(() => client.socket.destroy());
  const result = await client.next();
  assert.equal(result.kind, 'refused');
  assert.equal(result.reason, 'HSTACK_MEMORY_CAPACITY');
  assert.equal(broker.status().waitingCount, 0);
  assert.equal(broker.status().reservedMemoryKiB, 20 * gibKiB);
  const follower = await acquire(root, 3 * gibKiB, t);
  await held.release();
  const admitted = await follower.admit();
  assert.equal(admitted.admitted.floorKiB, 3 * gibKiB);
});

for (const adaptive of [false, true]) test(`an unachievable ${adaptive ? 'adaptive' : 'fixed'} head yields spare memory and pledges subsequent releases after recovery`, linux, async t => {
  const clock = captureRecoveryClock(t);
  let availableMemoryKiB = 60;
  const { root, broker } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB, totalMemoryKiB: 100 }),
  });
  const holder = await acquire(root, 20, t);
  const held = await holder.admit();
  const head = await acquire(root, adaptive ? 120 : 80, t, adaptive ? {
    arrivedAt: Date.now() - headReservationDelayMs,
    floorOptions: [{ floorKiB: 120, workers: 2 }, { floorKiB: 80, workers: 1 }],
  } : { arrivedAt: Date.now() - headReservationDelayMs });
  const check = await request(root, { kind: 'check', floorKiB: 10, cpuCost: 1 });
  const spare = await check.next();
  check.socket.destroy();
  assert.equal(spare.achievableMemoryKiB, 60);
  assert.equal(spare.unreservedMemoryKiB, 40, 'non-admitted pressure cannot be drained by holding the head reservation');
  assert.equal(spare.kind, 'admitted', 'read-only checks expose the same spare memory as drain');
  const backfills = [];
  for (let index = 0; index < 4; index += 1) {
    const follower = await acquire(root, 10, t);
    backfills.push(await follower.admit());
  }
  assert.equal(broker.status().activeCount, 5, 'all four small waiters backfill the unachievable head');
  assert.equal(broker.status().waitingCount, 1, 'the unachievable head stays queued with its original arrival');

  // P03 ORCH 2026-12-10 14:01 UTC: once available memory recovers so the head's
  // floor fits, the head holds immediately and newer smaller jobs wait behind it.
  availableMemoryKiB = 80;
  const samples = broker.status().sampleCount;
  await clock.tick();
  assert.equal(broker.status().sampleCount, samples + 1, 'one existing recovery observation serves the queue');
  assert.equal(broker.status().unreservedMemoryKiB, 0);
  const younger = await acquire(root, 5, t);
  const barrier = await request(root, { kind: 'sample' });
  await barrier.next();
  barrier.socket.destroy();
  assert.equal(broker.status().waitingCount, 2, 'younger small job waits behind the recovered head');
  await held.release();
  for (const backfill of backfills) await backfill.release();
  const resumed = await head.admit();
  assert.equal(resumed.admitted.floorKiB, 80);
  assert.equal(broker.status().waitingCount, 1);
  await resumed.release();
  const alsoHeld = await younger.admit();
  assert.equal(broker.status().waitingCount, 0);
  await alsoHeld.release();
});

test('temporary memory pressure without broker slots is busy, not impossible physical capacity', linux, async t => {
  const { root, broker } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB: 20, totalMemoryKiB: 100 }),
  });
  const client = await acquire(root, 50, t, { noWait: true });
  const result = await client.next();
  assert.equal(result.kind, 'refused');
  assert.equal(result.reason, 'HSTACK_MEMORY_BUSY');
  const check = await request(root, { kind: 'check', floorKiB: 50 });
  assert.equal((await check.next()).reason, 'HSTACK_MEMORY_BUSY');
  check.socket.destroy();
  assert.equal(broker.status().sampleCount, 2);
  const fitting = await acquire(root, 10, t);
  const held = await fitting.admit();
  await held.release();
});

test('worker disk reservations leave a fitting second request queued until the first exits', linux, async t => {
  const totalBytes = 40_000_000_000;
  const availableBytes = 22_500_000_000;
  const diskOptions = request => ({ ...request, commandClass: request.resourceClass,
    observeFilesystem: () => ({ device: 'worker-scratch', totalBytes, availableBytes }) });
  const { root } = await fixture(t, {
    admitDisk: request => admitWorkerDiskBudget(diskOptions(request)),
    checkDisk: request => inspectWorkerDiskBudget(diskOptions(request)),
  });
  const options = { resourceClass: 'gate-entry-loads', minimumFreeBytes: 20_000_000_000 };
  const first = await (await acquire(root, 10, t, options)).admit();
  const second = await acquire(root, 10, t, options);
  const held = await requestAdmissionSample(root);
  assert.equal(held.activeCount, 1);
  assert.equal(held.waitingCount, 1);
  await first.release();
  const resumed = await second.admit();
  await resumed.release();
});

test('an overdue disk-only waiter preserves its turn without blocking jobs that reserve no disk',
  { ...linux, timeout: 5000 }, async t => {
  const diskOptions = request => ({ ...request, commandClass: request.resourceClass ?? request.className,
    observeFilesystem: () => ({ device: 'worker-scratch', totalBytes: 40_000_000_000, availableBytes: 22_500_000_000 }) });
  const { root } = await fixture(t, {
    admitDisk: request => admitWorkerDiskBudget(diskOptions(request)),
    checkDisk: request => inspectWorkerDiskBudget(diskOptions(request)),
  });
  const options = { className: 'validation', minimumFreeBytes: 20_000_000_000 };
  const running = await (await acquire(root, 10, t, options)).admit();
  const oldest = await acquire(root, 10, t, { ...options, arrivedAt: Date.now() - headReservationDelayMs });
  const later = await acquire(root, 10, t, options);
  assert.equal((await requestAdmissionSample(root)).waitingCount, 2);

  const compiler = await (await acquire(root, 10, t, {
    className: 'compilation', minimumFreeBytes: 22_000_000_000, noWait: true,
  })).admit();
  assert.equal((await requestAdmissionSample(root)).waitingCount, 2);

  await running.release();
  const oldestSlot = await oldest.admit(async () => {
    assert.equal((await requestAdmissionSample(root)).waitingCount, 1);
  });
  await oldestSlot.release();
  await (await later.admit()).release();
  await compiler.release();
});

test('focused validation reserves disk scratch until its slot releases', linux, async t => {
  const diskOptions = request => ({ ...request, commandClass: request.className,
    observeFilesystem: () => ({ device: 'worker-scratch', totalBytes: 40_000_000_000, availableBytes: 22_500_000_000 }) });
  const { root } = await fixture(t, {
    admitDisk: request => admitWorkerDiskBudget(diskOptions(request)),
    checkDisk: request => inspectWorkerDiskBudget(diskOptions(request)),
  });
  const options = { className: 'validation', resourceClass: 'focused-validation-cli', minimumFreeBytes: 20_000_000_000 };
  const first = await (await acquire(root, 10, t, options)).admit();
  const second = await acquire(root, 10, t, options);
  const held = await requestAdmissionSample(root);
  assert.equal(held.activeCount, 1, 'there is room for only one validation scratch reservation');
  assert.equal(held.waitingCount, 1);
  assert.equal(held.headWait.check, 'disk');
  assert.ok(held.headWait.requiredBytes > held.headWait.availableBytes);
  assert.deepEqual(held.headWait.blockingSlot, { slotId: first.admitted.slotId, phase: 'running' });
  assert.equal(held.headWait.device, undefined);
  await first.release();
  await (await second.admit()).release();
});

test('discounts only disk blocks already written in the running job scratch', linux, async t => {
  const capacity = 192 * 1024;
  const bytes = 128 * 1024;
  let available = capacity;
  const diskBudget = ({ reservations = new Map(), repoDir }) => {
    const device = String(fs.statSync(repoDir).dev);
    const fitsAlone = available >= bytes;
    const admitted = available - (reservations.get(device) ?? 0) >= bytes;
    return { admitted, waitingForReservations: fitsAlone && !admitted, requiredAdditionalBytes: bytes,
      filesystems: [{ device, path: repoDir }] };
  };
  const { root } = await fixture(t, { admitDisk: () => ({ admitted: true }), checkDisk: diskBudget });
  const scratch = join(root, 'job-scratch');
  await mkdir(scratch, { mode: 0o700 });
  const first = await acquire(root, 10, t, { diskScratch: scratch });
  const contender = await acquire(root, 10, t, { noWait: true });
  assert.equal((await contender.next()).reason, 'HSTACK_DISK_UNAVAILABLE',
    'an outstanding offer holds its entire share before the payload starts');
  const holder = await first.admit();
  const scratchFile = join(scratch, 'allocated');
  await writeFile(scratchFile, Buffer.alloc(bytes));
  const written = fs.statSync(scratchFile).blocks * 512;
  assert.ok(written >= bytes);
  // Free space between observations also gained one scratch-sized deletion by a third job.
  available = capacity - written + bytes;
  const next = await acquire(root, 10, t);
  const started = await next.admit();
  await started.release();
  await holder.release();
});

test('exact admission reserves a cold revision install before checkout, only once through preparation', linux, async t => {
  const floor = 8_600_000_000;
  const checkout = workerDiskAdditionalBytes('validation');
  let availableBytes = floor + checkout;
  const disk = request => inspectWorkerDiskBudget({ ...request, commandClass: request.className,
    observeFilesystem: () => ({ device: String(fs.statSync(request.repoDir).dev), availableBytes }),
  });
  const { root } = await fixture(t, { admitDisk: disk, checkDisk: disk, readRotationalDisk: () => false });
  const scratch = join(root, 'scratch');
  await mkdir(scratch, { mode: 0o700 });
  const env = { HAPPIER_STACK_STORAGE_DIR: root, HAPPIER_STACK_PM_CACHE_BASE_DIR: root, TMPDIR: scratch,
    HAPPIER_REMOTE_EXEC_COMMAND_TEMP: scratch, HAPPIER_ADMISSION_HOST_DISK_FLOOR_BYTES: String(floor) };
  const treesRoot = join(root, 'source-revision-trees');
  const demand = revisionInstallDiskDemand(treesRoot, env);
  const installIdentity = 'b'.repeat(64);
  const tree = 'a'.repeat(40);
  const request = { green: tree, command: ['node', '--test', 'test.mjs'], tests: [], component: '.',
    resourceClass: 'focused-validation', revisionInstalls: { [tree]: { nodeAbi: process.versions.modules, [process.arch]: installIdentity } } };
  const exactAdmission = await projectExactAdmission({ repoDir: root, phase: 'GREEN', request });
  const options = { root, className: request.resourceClass, floorKiB: 10, machine: 'fixture', repoDir: root,
    env, cacheBaseDir: root, noWait: true, exactAdmission };
  const source = join(scratch, 'GREEN');
  const install = (env, overrides) => runAdmittedTask({ root, repoDir: source, machine: 'fixture', env,
    className: 'dependency-install', floorKiB: 10, ...demand, ...overrides }, () => 'installed');
  const shortage = { code: 'HSTACK_DISK_UNAVAILABLE' };
  const beforeCheckout = () => assert.rejects(runAdmittedTask(options, () => assert.fail('checkout started')), shortage);
  await beforeCheckout();
  // An older controller can retain an offer across a native client upgrade.
  const { revisionInstall, ...parked } = exactAdmission;
  await assert.rejects(runAdmittedTask({ ...options, exactAdmission: parked },
    () => assert.fail('unprojected checkout started')), shortage);
  const dir = revisionInstallDir(treesRoot, installIdentity);
  await mkdir(join(dir, 'node_modules'), { recursive: true });
  const marker = join(dir, '.happier-revision-tree.json');
  await writeFile(marker, JSON.stringify({ installIdentity, binPaths: ['node_modules/.bin/missing'] }));
  await beforeCheckout();
  availableBytes += demand.requiredAdditionalBytes;
  await runAdmittedTask(options, async granted => {
    await mkdir(source);
    await assert.rejects(install(granted, { scratchRoot: join(root, 'other') }), shortage);
    assert.equal(await install(granted), 'installed');
    await setCommitAdmissionDiskIdle(granted, true);
    assert.equal(await install(granted, { scratchRoot: join(root, 'other') }), 'installed',
      'the install window must be free after preparation');
  });
  availableBytes = floor + checkout;
  await writeFile(marker, JSON.stringify({ installIdentity, binPaths: [] }));
  await assert.rejects(runAdmittedTask({ ...options, exactAdmission: { ...exactAdmission,
    revisionInstall: { ...exactAdmission.revisionInstall, nodeAbi: 'other' } } }, () => assert.fail('wrong ABI reused')), shortage);
  await runAdmittedTask(options, async granted => {
    // A warm estimate does not authorize an install if the pin subsequently misses.
    await assert.rejects(install(granted), shortage);
  });
});

test('a focused primary refuses an unpublished install before checkout and again if it disappears at READY', linux, async t => {
  const { root } = await fixture(t, { admitDisk: inspectIoTestDisk, checkDisk: inspectIoTestDisk, readRotationalDisk: () => true,
    readCpuPressure: () => 0, readIoFullPressure: () => 0, cpuCores: 32, readHostLoad: () => 0,
    readMemory: () => ({ availableMemoryKiB: 64 * 1024 ** 2, totalMemoryKiB: 64 * 1024 ** 2 }) });
  const scratch = join(root, 'scratch');
  await mkdir(scratch, { mode: 0o700 });
  const env = { HOME: root, HAPPIER_STACK_STORAGE_DIR: root, HAPPIER_STACK_PM_CACHE_BASE_DIR: root, TMPDIR: scratch,
    HAPPIER_REMOTE_EXEC_COMMAND_TEMP: scratch };
  const identity = 'b'.repeat(64);
  const tree = 'a'.repeat(40);
  const input = { green: tree, command: ['node', '--test', 'test.mjs'], tests: [], component: 'apps/ui',
    resourceClass: 'focused-validation-ui', focusedWorktree: true,
    revisionInstalls: { [tree]: { nodeAbi: process.versions.modules, [process.arch]: identity } } };
  const admission = await projectExactAdmission({ repoDir: root, phase: 'GREEN', request: input });
  const options = { root, className: input.resourceClass, floorKiB: 10, machine: 'fixture', repoDir: root,
    env, cacheBaseDir: root, noWait: true, exactAdmission: { ...admission, requiredFocusedSourceRepo: 'store' } };
  const code = 'HSTACK_REVISION_INSTALL_UNAVAILABLE';
  const child = spawn(process.execPath, [fileURLToPath(new URL('./admission_client.mjs', import.meta.url)),
    '--run', `--root=${root}`, `--class=${input.resourceClass}`, '--floor-kib=10', '--machine=fixture',
    `--repo=${root}`, '--no-wait', '--failure-id=primary', `--exact-admission=${JSON.stringify(options.exactAdmission)}`,
    '--', process.execPath, '-e', 'process.exit(42)'], {
    env: { ...buildNativeAdmissionFixtureEnv(), ...env }, stdio: ['ignore', 'ignore', 'pipe'], signal: t.signal,
  });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  assert.deepEqual(await once(child, 'close'), [75, null], stderr);
  assert.ok(stderr.includes('HSTACK_ADMISSION_PRE_GRANT:primary:' + code), stderr);
  assert.equal((await requestAdmissionSample(root)).activeCount, 0);
  assert.equal(await runAdmittedTask({ ...options, exactAdmission: admission }, () => 'fallback'), 'fallback');
  for await (const sample of watchAdmissionSamples(root, { signal: t.signal })) {
    if (!sample.activeCount) break;
  }
  const treesRoot = join(root, 'source-revision-trees');
  const dir = revisionInstallDir(treesRoot, identity);
  await mkdir(join(dir, 'node_modules'), { recursive: true });
  const marker = join(dir, '.happier-revision-tree.json');
  await writeFile(marker, JSON.stringify({ installIdentity: identity, binPaths: [] }));
  const offer = await acquire(root, 10, t, { noWait: true, focusedWorktree: true, diskScratch: scratch,
    resourceClass: input.resourceClass,
    revisionInstall: { ...revisionInstallDiskDemand(treesRoot, env), identity, requirePublished: true } });
  const lost = await offer.admit(() => rm(marker), 'refused');
  assert.equal(lost.admitted.reason, code);
  await writeFile(marker, JSON.stringify({ installIdentity: identity, binPaths: [] }));
  const watch = await request(root, { kind: 'watch', capacity: true });
  t.after(() => watch.socket.destroy());
  const { capacityWatchId } = await watch.next();
  const waiting = { ...options, capacityWatchId, arrivedAt: Date.now() - 1500,
    exactAdmission: { ...options.exactAdmission, capacityOfferId: 'original' } };
  await assert.rejects(runAdmittedTask(waiting, () => assert.fail('cold checkout started')),
    { code: 'HSTACK_FOCUSED_CHECKOUT_UNAVAILABLE', preGrant: true, capacityReason: 'checkout' });
  const idle = await seedFocusedCheckout(root, join(root, 'seed'), join(root, 'store'), root);
  const wake = await watch.next();
  assert.equal(wake.capacityReason, 'checkout');
  assert.equal(wake.capacityWatchId, capacityWatchId);
  const inode = (await lstat(idle)).ino;
  await runAdmittedTask(waiting, async grant => {
    assert.equal(grant.HAPPIER_EXACT_FOCUSED_SOURCE_CLAIMED, identity);
    assert.equal((await lstat(focusedSourceDirectory(scratch))).ino, inode);
    const next = await (await acquire(root, 10, t, { noWait: true })).next();
    assert.match(next.cause, /rotational disk already has an active writer/u);
  });
});

test('exact installation checks store capacity separately and counts a shared staging device once', linux, async () => {
  const floor = 8_600_000_000;
  const checkout = workerDiskAdditionalBytes('validation');
  const demand = revisionInstallDiskDemand('/fixture/staging', {});
  const install = demand.requiredAdditionalBytes;
  const options = { repoDir: '/fixture/checkout', diskScratch: '/fixture/checkout', minimumFreeBytes: floor,
    commandClass: 'validation', revisionInstall: demand,
    observeFilesystem: path => path === '/fixture/checkout'
      ? { device: 'checkout', availableBytes: floor + checkout + install }
      : { device: 'store', availableBytes: floor + install } };
  assert.equal((await inspectWorkerDiskBudget(options)).admitted, true);
  const refused = await inspectWorkerDiskBudget({ ...options, reservations: new Map([['store', 1]]) });
  assert.deepEqual(refused.reservedCapacity, { device: 'store', requiredBytes: floor + install, availableBytes: floor + install - 1 });
});

test('paired exact disk wait fits after a sibling publishes the requested installation', linux, async t => {
  const floor = 8_600_000_000;
  const checkout = workerDiskAdditionalBytes('validation');
  let declined;
  const disk = request => {
    declined = request;
    return inspectWorkerDiskBudget({ ...request, commandClass: request.className,
      observeFilesystem: () => ({ device: 'root', availableBytes: floor + checkout }) });
  };
  const { root } = await fixture(t, { admitDisk: disk, checkDisk: disk });
  const tree = 'd'.repeat(40);
  const installIdentity = 'e'.repeat(64);
  const workerRequest = join(root, 'request.json');
  await writeFile(workerRequest, JSON.stringify({ revisionInstalls: { [tree]: { nodeAbi: process.versions.modules, [process.arch]: installIdentity } } }));
  const env = { HAPPIER_STACK_STORAGE_DIR: root, TMPDIR: root, HAPPIER_REMOTE_EXEC_COMMAND_TEMP: root,
    HAPPIER_GIT_WORKER_REQUEST: workerRequest, HAPPIER_ADMISSION_HOST_DISK_FLOOR_BYTES: String(floor) };
  const entry = fileURLToPath(new URL('../../../../../scripts/testing/runExactTree.mjs', import.meta.url));
  const offer = () => runAdmissionCommand({ root, repoDir: root, cacheBaseDir: root, machine: 'fixture', env,
    noWait: true, className: 'focused-validation', floorKiB: 10, command: process.execPath,
    args: [entry, '--admitted', 'GREEN', tree], treeIds: [tree] });
  assert.equal(await offer(), 75);
  const dir = revisionInstallDir(join(root, 'source-revision-trees'), installIdentity);
  await mkdir(join(dir, 'node_modules'), { recursive: true });
  await writeFile(join(dir, '.happier-revision-tree.json'), JSON.stringify({ installIdentity, binPaths: [] }));
  assert.equal((await disk(declined)).admitted, true, 'the waiting offer must not require a second cold installation');
  await writeFile(workerRequest, '{}');
  assert.equal(await offer(), 75, 'older paired launches have no proof of a reusable installation');
});

test('an inherited cold install uses measured checkout blocks before refusing the write window', linux, async t => {
  const floor = 1_000_000;
  const checkout = workerDiskAdditionalBytes('validation');
  const install = 512 * 1024;
  let availableBytes = floor + checkout + install;
  const disk = request => inspectWorkerDiskBudget({ ...request, commandClass: request.className,
    observeFilesystem: () => ({ device: String(fs.statSync(request.repoDir).dev), availableBytes }),
  });
  const { root } = await fixture(t, { admitDisk: disk, checkDisk: disk });
  const scratch = join(root, 'checkout');
  await mkdir(scratch, { mode: 0o700 });
  const parent = await (await acquire(root, 10, t, { resourceClass: 'focused-validation-ui',
    minimumFreeBytes: floor, diskScratch: scratch })).admit();
  const allocated = join(scratch, 'tree');
  await writeFile(allocated, Buffer.alloc(128 * 1024));
  availableBytes -= fs.statSync(allocated).blocks * 512;
  const child = () => acquire(root, 10, t, { className: 'dependency-install', inheritedDiskSlot: process.pid,
    minimumFreeBytes: floor, requiredAdditionalBytes: install });
  const nested = await (await child()).admit();
  assert.equal(nested.reserved.diskParentSlot, process.pid);
  assert.equal(nested.reserved.floorKiB, 0);
  assert.equal(nested.reserved.diskReservations[0].bytes, install);
  await nested.release();
  assert.equal((await requestAdmissionSample(root)).activeCount, 1);
  // The unwritten part of the checkout remains reserved, even after the scan.
  availableBytes -= install;
  const refused = await (await child()).next();
  assert.equal(refused.reason, 'HSTACK_DISK_UNAVAILABLE');
  assert.equal(refused.cause, 'worker disk headroom reserved by live grants');
  await parent.release();
});

test('a running disk scan leaves broker status responsive and wakes its disk waiter', { ...linux, timeout: 5000 }, async t => {
  const bytes = 128 * 1024;
  const childObserved = Promise.withResolvers();
  const diskBudget = ({ reservations = new Map(), repoDir, className }) => {
    if (className === 'compilation') return { admitted: true, requiredAdditionalBytes: 0, filesystems: [] };
    const device = String(fs.statSync(repoDir).dev);
    const admitted = (reservations.get(device) ?? 0) < bytes / 2;
    if (className === 'dependency-install') childObserved.resolve();
    return { admitted, waitingForReservations: !admitted, requiredAdditionalBytes: bytes,
      ...(!admitted ? { reservedCapacity: { device, requiredBytes: bytes, availableBytes: 0 } } : {}),
      filesystems: [{ device, path: repoDir }] };
  };
  const { root } = await fixture(t, { admitDisk: () => ({ admitted: true }), checkDisk: diskBudget, readCpuPressure: () => 0 });
  const scratch = join(root, 'scratch');
  await mkdir(scratch, { mode: 0o700 });
  const started = join(root, 'disk-scan-started');
  const release = join(root, 'disk-scan-release');
  await writeFile(join(root, 'du'), [
    '#!/bin/sh', `touch "${started}"`,
    `for i in $(seq 1 150); do [ ! -f "${release}" ] && [ -d "${root}" ] || break; sleep 0.02; done`,
    'exec /usr/bin/du "$@"', '',
  ].join('\n'), { mode: 0o700 });
  const path = process.env.PATH;
  process.env.PATH = `${root}:${path}`;
  t.after(() => { process.env.PATH = path; });
  const holder = await (await acquire(root, 10, t, { diskScratch: scratch })).admit();
  const waiting = await acquire(root, 10, t);
  while (!fs.existsSync(started)) {
    t.signal.throwIfAborted();
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  let timeout;
  let observed;
  const observe = async () => {
    const sample = await requestAdmissionSample(root);
    const unrelated = await acquire(root, 10, t, { className: 'compilation', noWait: true });
    const running = await unrelated.admit();
    const child = await acquire(root, 10, t, { className: 'dependency-install', inheritedDiskSlot: process.pid,
      requiredAdditionalBytes: bytes });
    await childObserved.promise;
    await running.release();
    assert.equal((await requestAdmissionSample(root)).activeCount, 1);
    return { sample, child };
  };
  const observations = observe();
  try {
    try {
      observed = await Promise.race([
        observations, new Promise(resolve => { timeout = setTimeout(resolve, 700, null); }),
      ]);
      await writeFile(join(scratch, 'new-bytes'), Buffer.alloc(bytes));
    } finally {
      clearTimeout(timeout);
      await writeFile(release, '');
    }
    await observations;
    assert.equal(observed?.sample.waitingCount, 1, 'status and new admission must answer while du is still held');
    assert.equal((await observed.child.next()).reason, 'HSTACK_ADMISSION_INHERITANCE_REQUIRED',
      'an orphaned install cannot take the newly measured capacity after its parent exits');
    await (await waiting.admit()).release();
  } finally {
    waiting.socket.destroy();
    await holder.release();
  }
});

test('disk waiters share one scratch scan until the next disk retry', { ...linux, timeout: 5000 }, async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const clock = captureRecoveryClock(t);
  const bytes = 128 * 1024;
  const firstCredit = Promise.withResolvers();
  const diskBudget = ({ reservations = new Map(), repoDir }) => {
    const device = String(fs.statSync(repoDir).dev);
    const reserved = reservations.get(device) ?? 0;
    if (reserved > bytes / 2 && reserved < bytes) firstCredit.resolve();
    const admitted = reserved < bytes / 2;
    return { admitted, waitingForReservations: !admitted, requiredAdditionalBytes: bytes,
      filesystems: [{ device, path: repoDir }] };
  };
  const { root } = await fixture(t, { admitDisk: () => ({ admitted: true }), checkDisk: diskBudget });
  const scans = join(root, 'disk-scans');
  const du = join(root, 'du');
  await writeFile(du, '#!/bin/sh\nprintf "scan\\n" >> "$ADMISSION_TEST_DISK_SCANS"\nexec /usr/bin/du "$@"\n', { mode: 0o700 });
  const path = process.env.PATH;
  process.env.PATH = `${root}:${path}`;
  process.env.ADMISSION_TEST_DISK_SCANS = scans;
  t.after(() => { process.env.PATH = path; delete process.env.ADMISSION_TEST_DISK_SCANS; });
  const scratch = join(root, 'scratch');
  await mkdir(scratch, { mode: 0o700 });
  await writeFile(join(scratch, 'initial'), Buffer.alloc(16 * 1024));
  const holder = await (await acquire(root, 10, t, { diskScratch: scratch })).admit();
  const waiting = await acquire(root, 10, t);
  await firstCredit.promise;
  for (let i = 0; i < 3; i++) {
    await clock.tick();
    assert.equal((await requestAdmissionSample(root)).waitingCount, 1);
  }
  assert.equal(await readFile(scans, 'utf8'), 'scan\n',
    'one waiting job must not walk the same running job every broker tick');
  await writeFile(join(scratch, 'allocated'), Buffer.alloc(bytes));
  now += 60_000;
  await clock.tick();
  const admitted = await waiting.admit();
  assert.equal(await readFile(scans, 'utf8'), 'scan\nscan\n',
    'the ready check reuses the offer measurement and still checks live free space');
  await admitted.release();
  const following = await (await acquire(root, 10, t, { noWait: true })).admit();
  assert.equal(await readFile(scans, 'utf8'), 'scan\nscan\n',
    'a separate decision keeps the running holder credit without scanning again');
  await following.release();
  await holder.release();
});

test('a rendered commit worker drops its disk charge and checks capacity before rendering again', linux, async t => {
  const bytes = 128 * 1024;
  const diskBudget = ({ reservations = new Map(), repoDir }) => {
    const device = String(fs.statSync(repoDir).dev);
    const admitted = (reservations.get(device) ?? 0) === 0;
    return { admitted, waitingForReservations: !admitted, requiredAdditionalBytes: bytes,
      filesystems: [{ device, path: repoDir }] };
  };
  const { root } = await fixture(t, { admitDisk: () => ({ admitted: true }), checkDisk: diskBudget });
  const scratch = join(root, 'render-scratch');
  await mkdir(scratch, { mode: 0o700 });
  const holder = await (await acquire(root, 10, t, {
    resourceClass: 'gate-entry-loads', diskScratch: scratch,
  })).admit();
  const phase = async idle => (await request(root, { kind: 'slot-disk-phase', address: holder.slotAddress, idle })).next();
  const waiting = await acquire(root, 10, t);
  assert.equal((await requestAdmissionSample(root)).waitingCount, 1);
  assert.equal((await phase(true)).kind, 'admitted');
  const started = await waiting.admit();
  assert.equal((await phase(false)).reason, 'HSTACK_DISK_UNAVAILABLE');
  await started.release();
  assert.equal((await phase(false)).kind, 'admitted');
  await holder.release();
});

test('capacity subscribers receive only wake frames while legacy subscribers receive diagnostics', linux, async t => {
  const { root } = await fixture(t);
  const capacityWatch = await request(root, { kind: 'watch', capacity: true });
  t.after(() => capacityWatch.socket.destroy());
  const baseline = await capacityWatch.next();
  assert.deepEqual(baseline, { kind: 'sample', capacityChanged: false,
    capacityWatchId: baseline.capacityWatchId, capacityWatchSequence: 0, capacityHeadSupported: true,
    nextServiceClass: 'focused' });
  assert.equal(typeof baseline.capacityWatchId, 'string');
  const legacyWatch = await request(root, { kind: 'watch' });
  t.after(() => legacyWatch.socket.destroy());
  const initial = await legacyWatch.next();
  assert.equal(initial.kind, 'sample');
  assert.equal(initial.activeCount, 0);
  assert.ok(Object.hasOwn(initial, 'expectedStartMs'));
  assert.equal(initial.capacityChanged, undefined);
  assert.equal(initial.capacityHeadSupported, undefined);

  const holder = await (await acquire(root, 1, t)).admit();
  capacityWatch.socket.write(JSON.stringify({ kind: 'sample' }) + '\n');
  assert.equal((await capacityWatch.next()).activeCount, 1);
  assert.equal((await legacyWatch.next()).activeCount, 1);
  await holder.release();
});

for (const stage of ['rejoining', 'offered', 'ready']) {
  test(`a job blocked by physical disk while ${stage} keeps its original turn`, { ...linux, timeout: 5000 }, async t => {
    const clock = captureRecoveryClock(t);
    const minimumFreeBytes = 20_000_000_000;
    const enoughForOne = minimumFreeBytes + workerDiskAdditionalBytes('validation');
    let availableBytes = stage === 'rejoining' ? enoughForOne - 1 : enoughForOne;
    const arrivedAt = Date.now() - 10_000;
    const shortageObserved = Promise.withResolvers();
    const inspectDisk = request => inspectWorkerDiskBudget({ ...request, commandClass: request.className,
      observeFilesystem: () => {
        if (request.arrivedAt === arrivedAt && availableBytes < enoughForOne) shortageObserved.resolve();
        return { device: 'worker-scratch', totalBytes: 40_000_000_000, availableBytes };
      } });
    const { root } = await fixture(t, { admitDisk: inspectDisk, checkDisk: inspectDisk });
    const options = { minimumFreeBytes };
    const acquireOlder = () => acquire(root, 10, t, { ...options, arrivedAt });
    const sample = () => requestAdmissionSample(root, { kind: 'sample', includeQueue: true });

    let older;
    if (stage === 'offered') {
      const holder = await (await acquire(root, 95, t)).admit();
      older = await acquireOlder();
      assert.equal((await sample()).waitingCount, 1, 'the disk initially fits while memory holds the job');
      availableBytes = enoughForOne - 1;
      await holder.release();
    } else {
      older = await acquireOlder();
      if (stage === 'ready') {
        assert.equal((await older.next()).kind, 'reserved');
        availableBytes = enoughForOne - 1;
        older.socket.write(JSON.stringify({ kind: 'ready' }) + '\n');
      }
    }

    await shortageObserved.promise;
    const refused = await (await acquire(root, 10, t, { ...options, noWait: true })).next();
    assert.equal(refused.reason, 'HSTACK_DISK_UNAVAILABLE');
    assert.equal(refused.preGrant, true);
    const queued = await sample();
    assert.deepEqual(queued.queue.waiting.map(({ arrivedAt, waitCheck }) => ({ arrivedAt, waitCheck })),
      [{ arrivedAt, waitCheck: 'disk' }], 'the original acquire survives the physical disk shortfall');
    assert.equal(queued.reservedMemoryKiB, 0, 'a disk waiter does not retain a provisional slot');

    const younger = await acquire(root, 10, t, { ...options, arrivedAt: arrivedAt + 1 });
    assert.equal((await sample()).waitingCount, 2);
    availableBytes = enoughForOne;
    await clock.tick();
    const oldestGrant = await older.admit();
    assert.deepEqual((await sample()).queue.waiting.map(row => row.arrivedAt), [arrivedAt + 1]);
    await oldestGrant.release();
    await (await younger.admit()).release();
  });
}

const inspectIoTestDisk = request => inspectWorkerDiskBudget({ ...request, commandClass: request.className,
  observeFilesystem: () => ({ device: 'worker-scratch', totalBytes: 120_000_000_000, availableBytes: 90_000_000_000 }),
});

test('a live QA browser leaves the rotational writer for a checkout while explicit writes still wait', linux, async t => {
  const { root } = await fixture(t, { cpuCores: 64, admitDisk: inspectIoTestDisk, checkDisk: inspectIoTestDisk,
    readMemory: () => ({ availableMemoryKiB: 64 * 1024 ** 2, totalMemoryKiB: 64 * 1024 ** 2 }),
    readCpuPressure: () => 0, readIoFullPressure: () => 0, readRotationalDisk: () => true });
  const browser = { resourceClass: 'qa-browser', cpuCost: 3, floorKiB: HEAVYWEIGHT_COMMAND_RESOURCES['qa-browser'].memoryKiB, noWait: true };
  const session = await (await acquire(root, 10, t, browser)).admit();
  const checkout = await (await acquire(root, 10, t, { noWait: true })).admit();
  const second = await (await acquire(root, 10, t, browser)).admit();
  const legacy = await acquire(root, 10, t, { ...browser, className: 'qa-browser', resourceClass: undefined });
  assert.equal((await legacy.next()).reason, 'HSTACK_DISK_UNAVAILABLE');
  const writing = await acquire(root, 10, t, { ...browser, requiredAdditionalBytes: 1024 });
  assert.equal((await writing.next()).reason, 'HSTACK_DISK_UNAVAILABLE');
  await second.release();
  await checkout.release();
  await session.release();
});

test('a nominated worktree keeps the next rotational writer through reacquire before an aged install', linux, async t => {
  const { root } = await fixture(t, { cpuCores: 64, admitDisk: inspectIoTestDisk, checkDisk: inspectIoTestDisk,
    readCpuPressure: () => 0, readIoFullPressure: () => 0, readRotationalDisk: () => true });
  const writer = await (await acquire(root, 10, t)).admit();
  const now = Date.now();
  const install = await acquire(root, 10, t, { className: 'dependency-install', cpuCost: 1, arrivedAt: now - headReservationDelayMs - 1 });
  const watch = await request(root, { kind: 'watch', capacity: true });
  t.after(() => watch.socket.destroy());
  const { capacityWatchId } = await watch.next();
  const focused = () => acquire(root, 10, t, { ...priorityIdentity(root, 'focused'), cpuCost: 1,
    arrivedAt: now, focusedWorktree: true, noWait: true, capacityWatchId, capacityHeadId: 'focus', capacityOfferId: 'offer' });
  const refusal = await (await focused()).next();
  assert.equal(refusal.reason, 'HSTACK_DISK_UNAVAILABLE');
  const older = install.admit();
  const first = Promise.race([watch.next(), older]);
  await writer.release();
  assert.deepEqual((await first).capacityOfferIds, ['offer']);
  const sample = await requestAdmissionSample(root, { kind: 'sample', includeQueue: true });
  assert.equal(sample.activeCount, 0);
  assert.equal(sample.queue.waiting.find(row => row.waitCheck === 'awaiting-reacquire')?.arrivedAt, now);
  const slot = await (await focused()).admit();
  const later = await acquire(root, 10, t, { ...priorityIdentity(root, 'focused'), cpuCost: 1, focusedWorktree: true });
  const younger = later.admit();
  assert.equal((await requestAdmissionSample(root)).waitingCount, 2);
  await slot.release();
  assert.equal(await Promise.race([older.then(() => 'install'), younger.then(() => 'focus')]), 'install');
  await (await older).release();
  await (await younger).release();
});

test('a protected install holds only its writer and reports the disk wait to focused checkouts', linux, async t => {
  const { root } = await fixture(t, { cpuCores: 64, admitDisk: inspectIoTestDisk, checkDisk: inspectIoTestDisk,
    readCpuPressure: () => 0, readIoFullPressure: () => 0, readRotationalDisk: () => true });
  const writer = await (await acquire(root, 10, t)).admit();
  const head = await acquire(root, 10, t, { className: 'dependency-install', arrivedAt: Date.now() - headReservationDelayMs - 1 });
  assert.equal((await requestAdmissionSample(root)).headWait.diskGate, 'rotational-writer');
  const compute = await (await acquire(root, 10, t, { className: 'compilation', cpuCost: 1, noWait: true })).admit();
  const watch = await request(root, { kind: 'watch', capacity: true });
  t.after(() => watch.socket.destroy());
  const { capacityWatchId } = await watch.next();
  const checkout = await acquire(root, 10, t, { resourceClass: 'focused-validation', cpuCost: 1, noWait: true,
    capacityWatchId, capacityHeadId: 'legacy' });
  const refusal = await checkout.next();
  assert.equal(refusal.reason, 'HSTACK_DISK_UNAVAILABLE');
  assert.match(refusal.cause, /rotational disk/);
  assert.equal(refusal.capacityWatchArmed, true);
  assert.equal(refusal.capacityHeadHeld, undefined);
  assert.equal((await requestAdmissionSample(root)).waitingCount, 1);
  await writer.release();
  await (await head.admit()).release();
  await compute.release();
});

test('full I/O pressure gates checkout, materialization and install while compute can start', linux, async t => {
  let pressure = 52.11;
  const { root } = await fixture(t, { admitDisk: inspectIoTestDisk, checkDisk: inspectIoTestDisk,
    readCpuPressure: () => 0, readIoFullPressure: () => pressure, readRotationalDisk: () => false });
  for (const className of ['validation', 'source-replica', 'dependency-install']) {
    const write = await acquire(root, 10, t, { className, noWait: true });
    const refusal = await write.next();
    assert.equal(refusal.reason, 'HSTACK_DISK_UNAVAILABLE');
    assert.match(refusal.cause, /full I\/O pressure/u);
  }
  const compute = await (await acquire(root, 10, t, { className: 'compilation' })).admit();
  await compute.release();
  pressure = 49.41;
  await (await acquire(root, 10, t)).admit();
});

test('a ready exact head retains its tie break when two phases arrived in the same millisecond', linux, async t => {
  const { root } = await fixture(t, { readCpuPressure: () => 0 });
  const holder = await (await acquire(root, 70, t)).admit();
  const watch = await request(root, { kind: 'watch', capacity: true });
  t.after(() => watch.socket.destroy());
  const { capacityWatchId } = await watch.next();
  const arrivedAt = Date.now() - 2 * headReservationDelayMs;
  const offer = capacityHeadId => acquire(root, 60, t, { noWait: true, capacityWatchId, capacityHeadId, arrivedAt });
  for (const id of ['cli', 'ui']) assert.equal((await (await offer(id)).next()).capacityHeadHeld, true);
  await holder.release();
  assert.equal((await watch.next()).capacityChanged, true);
  await (await (await offer('cli')).admit()).release();
  assert.equal((await watch.next()).capacityChanged, true);
  await (await (await offer('ui')).admit()).release();
});

for (const size of [12, 256]) test(`host emergency scales with MemTotal on a ${size} GiB host through READY`, linux, async t => {
  const total = size * 1024 * 1024;
  const available = total - 1024 * 1024;
  const room = available - (size === 12 ? Math.ceil(total * 0.15) : emergencyKiB);
  const host = { hostAvailableMemoryKiB: available, hostTotalMemoryKiB: total };
  const { root } = await fixture(t, { readHostMemory: () => host, readCpuPressure: () => 0,
    readMemory: () => ({ ...host, availableMemoryKiB: available, totalMemoryKiB: total }) });
  assert.equal((await requestAdmissionSample(root)).unreservedMemoryKiB, room);
  assert.equal((await (await acquire(root, room + 1, t, { noWait: true })).next()).reason, 'HSTACK_MEMORY_BUSY');
  await (await (await acquire(root, room, t, { noWait: true })).admit()).release();
});

for (const rotational of [false, true]) test(
  `a protected exact head leaves room for a warm checkout when its cold install no longer fits (rotational=${rotational})`,
  { ...linux, timeout: 5000 }, async t => {
    const clock = captureRecoveryClock(t);
    const minimumFreeBytes = 8_600_000_000;
    const warm = minimumFreeBytes + workerDiskAdditionalBytes('validation');
    let availableBytes = warm;
    const disk = request => inspectWorkerDiskBudget({ ...request, commandClass: request.className,
      observeFilesystem: () => ({ device: 'worker', availableBytes }) });
    const { root } = await fixture(t, { admitDisk: disk, checkDisk: disk, readCpuPressure: () => 0,
      readIoFullPressure: () => 0, readRotationalDisk: () => rotational });
    const revisionInstall = revisionInstallDiskDemand(root, { HAPPIER_STACK_PM_CACHE_BASE_DIR: root });
    availableBytes += revisionInstall.requiredAdditionalBytes;
    const holder = await (await acquire(root, 70, t, { className: 'compilation' })).admit();
    const watch = await request(root, { kind: 'watch', capacity: true });
    t.after(() => watch.socket.destroy());
    const { capacityWatchId } = await watch.next();
    const arrivedAt = Date.now() - 2 * headReservationDelayMs;
    const offer = id => acquire(root, 60, t, { resourceClass: 'focused-validation', noWait: true, minimumFreeBytes,
      arrivedAt: id === 'cold' ? arrivedAt : arrivedAt + 1, queueFirst: true, diskScratch: root,
      capacityWatchId, capacityHeadId: id, capacityOfferId: id, ...(id === 'cold' ? { revisionInstall } : {}) });
    for (const id of ['cold', 'warm']) {
      const refusal = await (await offer(id)).next();
      assert.equal(refusal.reason, 'HSTACK_MEMORY_BUSY');
      assert.equal(refusal.capacityHeadHeld, true);
    }

    availableBytes = warm;
    await holder.release();
    await clock.tick();
    const waiting = async () => (await requestAdmissionSample(root, { kind: 'sample', includeQueue: true })).queue.waiting;
    assert.deepEqual((await watch.next()).capacityOfferIds, ['warm']);
    assert.equal((await waiting()).find(row => row.arrivedAt === arrivedAt)?.waitCheck, 'disk');
    const checkout = await (await offer('warm')).admit();
    availableBytes += revisionInstall.requiredAdditionalBytes;
    await clock.tick();
    const [contended] = await waiting();
    assert.equal(contended.waitCheck, 'disk');
    assert.equal(contended.diskGate, rotational ? 'rotational-writer' : undefined);
    await checkout.release();
    assert.deepEqual((await watch.next()).capacityOfferIds, ['cold']);
    assert.deepEqual((await waiting()).map(row => [row.arrivedAt, row.waitCheck]), [[arrivedAt, 'awaiting-reacquire']]);
    await (await (await offer('cold')).admit()).release();
  });

test('a protected capacity head stays on its watch when memory gives way to disk pressure',
  { ...linux, timeout: 5000 }, async t => {
    const clock = captureRecoveryClock(t);
    let pressure = 0;
    const { root } = await fixture(t, { admitDisk: inspectIoTestDisk, checkDisk: inspectIoTestDisk,
      readCpuPressure: () => 0, readIoFullPressure: () => pressure });
    const holder = await (await acquire(root, 70, t, { className: 'compilation' })).admit();
    const watch = await request(root, { kind: 'watch', capacity: true });
    t.after(() => watch.socket.destroy());
    const { capacityWatchId } = await watch.next();
    const arrivedAt = Date.now() - 2 * headReservationDelayMs;
    const offer = () => acquire(root, 50, t, { resourceClass: 'focused-validation', noWait: true,
      queueFirst: true, capacityWatchId, capacityHeadId: 'original', arrivedAt });
    const refused = await (await offer()).next();
    assert.equal(refused.reason, 'HSTACK_MEMORY_BUSY');
    assert.equal(refused.capacityHeadHeld, true);

    pressure = 55;
    await holder.release();
    await clock.tick();
    const held = await requestAdmissionSample(root, { kind: 'sample', includeQueue: true });
    assert.equal(held.queue.waiting[0].arrivedAt, arrivedAt);
    assert.equal(held.queue.waiting[0].diskGate, 'io-pressure');

    pressure = 0;
    await clock.tick();
    const wake = await watch.next('capacity-wait');
    assert.equal(wake.kind, 'sample', 'the capacity socket receives only capacity frames');
    assert.equal(wake.capacityWatchId, capacityWatchId);
    assert.equal(wake.capacityChanged, true);
    const grant = await (await offer()).admit();
    await grant.release();
  });

for (const rotational of [true, false]) {
  test(`disk writer admission on a ${rotational ? 'rotational' : 'nonrotational'} host`, linux, async t => {
    const { root } = await fixture(t, { admitDisk: inspectIoTestDisk, checkDisk: inspectIoTestDisk,
      readCpuPressure: () => 0, readIoFullPressure: () => 0, readRotationalDisk: () => rotational });
    const checkout = await (await acquire(root, 10, t)).admit();
    const install = () => acquire(root, 10, t, { className: 'dependency-install', commandClass: 'native-source-test',
      noWait: true });
    if (rotational) {
      const refusal = await (await install()).next();
      assert.equal(refusal.reason, 'HSTACK_DISK_UNAVAILABLE');
      assert.match(refusal.cause, /rotational disk/u);
    } else await (await install()).admit();
    await checkout.release();
    await (await install()).admit();
    if (rotational) {
      const secondCheckout = await acquire(root, 10, t, { noWait: true });
      assert.match((await secondCheckout.next()).cause, /rotational disk/u);
    }
  });
}

test('a Home blocked on source publication leaves the rotational writer for an App and keeps its arrival', linux, async t => {
  const { root } = await fixture(t, { admitDisk: inspectIoTestDisk, checkDisk: inspectIoTestDisk,
    readCpuPressure: () => 0, readIoFullPressure: () => 0, readRotationalDisk: () => true });
  const locks = [{ path: join(root, 'stack-state', 'source-bundles', 'build-producer.lock'), kind: 'workspace' }];
  const producer = await tryWorkspaceBuildResources({ locks, env: {} });
  assert.equal(producer.acquired, true);
  t.after(() => producer.release());
  const seat = { className: 'runtime-build', repoDir: join(root, 'app-seats'), requiredAdditionalBytes: 7_757_864_960 };
  await mkdir(seat.repoDir);
  const server = { ...seat, appSeatUnit: 'app-seat-home-server.service' };
  const probe = await (await acquire(root, 10, t, { ...server, noWait: true })).next();
  assert.deepEqual([probe.kind, probe.reason], ['refused', 'HSTACK_WORKSPACE_RESOURCE_BUSY']);
  const arrivedAt = Date.now() - headReservationDelayMs - 1000;
  const home = await acquire(root, 10, t, { ...server, arrivedAt });
  const sample = await requestAdmissionSample(root, { kind: 'sample', includeQueue: true });
  assert.deepEqual(sample.queue.waiting.map(row => [row.arrivedAt, row.waitCheck]), [[arrivedAt, 'publication-blocked']]);
  const wait = await home.next('queued');
  assert.deepEqual([wait.kind, wait.queuePosition, wait.countAhead, wait.waitCheck],
    ['queued', 1, 0, 'publication-blocked']);
  assert.deepEqual(wait.publicationHolders.map(holder => holder.pid), [process.pid]);
  const metro = await (await acquire(root, 10, t, { ...seat, appSeatUnit: 'app-seat-app-metro.service', noWait: true })).admit();
  await producer.release();
  await metro.release();
  const granted = await home.admit();
  assert.equal(granted.reserved.diskReservations[0].bytes, seat.requiredAdditionalBytes);
  assert.match((await (await acquire(root, 10, t, { noWait: true })).next()).cause, /rotational disk/u);
  const source = await tryWorkspaceBuildResources({ locks, env: {} });
  assert.equal(source.acquired, true, 'the detached source producer must be free to take its own lock');
  await source.release();
  await granted.release();
});

async function seedFocusedCheckout(root, scratch, repo, admissionRoot) {
  const source = focusedSourceDirectory(scratch);
  const scope = 'happier-jobs-1-2.scope';
  await mkdir(scratch, { mode: 0o700 });
  await mkdir(repo);
  await mkdir(join(source, '.git/objects/info'), { recursive: true, mode: 0o700 });
  await writeFile(join(source, '.git/objects/info/alternates'), join(repo, 'objects'));
  await writeFile(focusedSourceIndexFile(scratch), '');
  await writeFile(focusedSourceScopeFile(scratch), scope);
  assert.equal(publishFocusedWorktree(scratch, scope, admissionRoot), true);
  await rm(focusedSourceScopeFile(scratch));
  return focusedIdleDirectories(root)[0];
}

test('only a warm source CLI READY claims the checkout beside a rotational writer and keeps its bytes', linux, async t => {
  let pressure = 0;
  const diskReaders = { admitDisk: inspectIoTestDisk, checkDisk: inspectIoTestDisk,
    readCpuPressure: () => 0, readIoFullPressure: () => pressure, readRotationalDisk: () => true };
  const { root, broker, memoryReaders } = await fixture(t, { ...diskReaders, cpuCores: 3 });
  const scratch = join(root, 'scratch');
  const repo = join(root, 'repo.git');
  const idle = await seedFocusedCheckout(root, scratch, repo);
  const identity = 'b'.repeat(64);
  const install = revisionInstallDir(root, identity);
  await mkdir(join(install, 'node_modules'), { recursive: true });
  const marker = join(install, '.happier-revision-tree.json');
  const publish = () => writeFile(marker, JSON.stringify({ installIdentity: identity, binPaths: [] }));
  const inode = (await lstat(idle)).ino;
  const writer = await (await acquire(root, 10, t)).admit();
  const fields = { resourceClass: 'focused-validation-cli', component: 'apps/cli', focusedWorktree: true,
    focusedSourceRepo: repo, revisionInstall: { ...revisionInstallDiskDemand(root, {}), identity },
    diskScratch: scratch, noWait: true };
  const offer = (extra, floor = 10) => acquire(root, floor, t, { ...fields, ...extra });
  const blocked = async (extra, reason = 'HSTACK_DISK_UNAVAILABLE', floor) => {
    const response = await (await offer(extra, floor)).next();
    assert.equal(response.reason, reason, JSON.stringify(response));
  };
  await blocked();
  await publish();
  await blocked({ focusedSourceRepo: undefined });
  await blocked({ revisionInstall: undefined });
  await blocked({ component: 'apps/ui', resourceClass: 'focused-validation-ui' });
  pressure = 60;
  await blocked();
  pressure = 0;
  await blocked({}, 'HSTACK_MEMORY_BUSY', 95);
  const compute = await (await acquire(root, 10, t, { cacheBaseDir: undefined })).admit();
  const secondCompute = await (await acquire(root, 10, t, { cacheBaseDir: undefined })).admit();
  await blocked({}, 'HSTACK_CPU_BUSY');
  await compute.release();
  await secondCompute.release();
  await blocked({ minimumFreeBytes: 90_000_000_000 - workerDiskAdditionalBytes('validation') });
  const missed = await (await offer()).admit(() => rm(marker), 'refused');
  assert.equal(missed.admitted.reason, 'HSTACK_DISK_UNAVAILABLE');
  await missed.release();
  await publish();
  const aged = await acquire(root, 10, t, { className: 'dependency-install', cpuCost: 1,
    arrivedAt: Date.now() - headReservationDelayMs - 1 });
  assert.equal((await requestAdmissionSample(root)).headWait.diskGate, 'rotational-writer');
  let nextWriter;
  const holder = await (await offer()).admit(async () => {
    await writer.release();
    assert.equal((await requestAdmissionSample(root)).activeCount, 2, 'the provisional reader leaves the writer turn free');
    nextWriter = await aged.admit();
    assert.equal((await lstat(idle)).ino, inode);
  });
  assert.equal(holder.admitted.focusedSourceClaimed, true);
  assert.equal((await lstat(focusedSourceDirectory(scratch))).ino, inode);
  const other = join(root, 'other');
  await mkdir(other, { mode: 0o700 });
  // The writer can finish while this provisional client binds its socket.
  // That cannot turn a warm offer into a cold grant ahead of a queued writer.
  const lost = await (await offer({ diskScratch: other })).admit(async () => {
    await nextWriter.release();
    assert.equal((await requestAdmissionSample(root)).activeCount, 2);
  }, 'refused');
  assert.equal(lost.admitted.waitingFor, 'disk');
  await lost.release();
  assert.equal(fs.existsSync(focusedSourceDirectory(other)), false);
  await broker.close();
  const successor = createAdmissionBroker({ root, oldLockPath: join(root, 'old-admission.lock'),
    ...memoryReaders, ...diskReaders, readCpuCapacity: () => 128 });
  t.after(() => successor.close());
  await successor.start();
  await holder.report({ kind: 'slot-disk-reservations', reservations: holder.reserved.diskReservations,
    request: { repoDir: root, cacheBaseDir: root, className: 'validation', ...fields } });
  const tight = await (await acquire(root, 10, t, { noWait: true,
    minimumFreeBytes: 90_000_000_000 - workerDiskAdditionalBytes('validation') })).next();
  assert.equal(tight.reason, 'HSTACK_DISK_UNAVAILABLE');
  assert.doesNotMatch(tight.cause, /rotational disk/u);
  await (await acquire(root, 10, t, { noWait: true })).admit();
});

test('a source CLI client uses its own warm checkout without taking an aged writer’s next turn', linux, async t => {
  const { root } = await fixture(t, { admitDisk: inspectIoTestDisk, checkDisk: inspectIoTestDisk,
    readCpuPressure: () => 0, readIoFullPressure: () => 0, readRotationalDisk: () => true });
  const scratch = join(root, 'claim');
  const repo = join(root, 'store');
  const idle = await seedFocusedCheckout(root, scratch, repo);
  const identity = 'c'.repeat(64);
  const install = revisionInstallDir(join(root, 'source-revision-trees'), identity);
  await mkdir(join(install, 'node_modules'), { recursive: true });
  await writeFile(join(install, '.happier-revision-tree.json'), JSON.stringify({ installIdentity: identity, binPaths: [] }));
  const inode = (await lstat(idle)).ino;
  const writer = await (await acquire(root, 10, t, { focusedWorktree: true, resourceClass: 'focused-validation-ui' })).admit();
  const aged = await acquire(root, 10, t, { className: 'dependency-install', cpuCost: 1,
    arrivedAt: Date.now() - headReservationDelayMs - 1 });
  assert.equal((await requestAdmissionSample(root)).headWait.diskGate, 'rotational-writer');
  const env = { HOME: root, HAPPIER_STACK_STORAGE_DIR: root, HAPPIER_STACK_PM_CACHE_BASE_DIR: root,
    HAPPIER_REMOTE_EXEC_COMMAND_TEMP: scratch, TMPDIR: scratch };
  const options = { root, className: 'focused-validation-cli', component: 'apps/cli', entry: 'vitest', floorKiB: 10,
    machine: 'fixture', repoDir: root, env, cacheBaseDir: root, noWait: true, focusedWorktree: true };
  const revisionInstall = { nodeAbi: process.versions.modules, [process.arch]: identity };
  const run = facts => runAdmittedTask({ ...options, exactAdmission: { revisionInstall, ...facts } }, async granted => {
    assert.equal(granted.HAPPIER_EXACT_FOCUSED_SOURCE_CLAIMED, identity);
    assert.equal((await lstat(focusedSourceDirectory(scratch))).ino, inode);
    await assert.rejects(setCommitAdmissionDiskIdle(granted, false), { code: 'HSTACK_DISK_UNAVAILABLE' });
  });
  await assert.rejects(run({}), { code: 'HSTACK_DISK_UNAVAILABLE' });
  await assert.rejects(run({ focusedSourceRepo: 'store', revisionInstall: { ...revisionInstall, nodeAbi: 'old' } }),
    { code: 'HSTACK_DISK_UNAVAILABLE' });
  await run({ focusedSourceRepo: 'store', requiredFocusedSourceRepo: 'store' });
  assert.equal((await requestAdmissionSample(root)).headWait.diskGate, 'rotational-writer');
  await writer.release();
  await (await aged.admit()).release();
});

test('an exact validation yields its rotational write turn while retaining checkout space and compute', linux, async t => {
  const diskReaders = { admitDisk: inspectIoTestDisk, checkDisk: inspectIoTestDisk,
    readCpuPressure: () => 0, readIoFullPressure: () => 0, readRotationalDisk: () => true };
  const { root, broker, memoryReaders } = await fixture(t, diskReaders);
  const scratch = join(root, 'exact-scratch');
  await mkdir(scratch, { mode: 0o700 });
  const resourceClass = 'focused-validation';
  const holder = await (await acquire(root, 10, t, { resourceClass, diskScratch: scratch })).admit();
  const before = await (await acquire(root, 10, t, { noWait: true })).next();
  assert.match(before.cause, /rotational disk/u);

  assert.equal(holder.reserved.diskPhase, true);
  const phase = await request(root, { kind: 'slot-disk-phase', address: holder.slotAddress, idle: true });
  assert.equal((await phase.next()).kind, 'admitted');

  const spaceLimited = await (await acquire(root, 10, t, { noWait: true,
    minimumFreeBytes: 90_000_000_000 - workerDiskAdditionalBytes('validation') })).next();
  assert.equal(spaceLimited.reason, 'HSTACK_DISK_UNAVAILABLE');
  assert.doesNotMatch(spaceLimited.cause, /rotational disk/u);
  const next = await (await acquire(root, 10, t, { noWait: true })).admit();
  assert.equal((await requestAdmissionSample(root)).activeCount, 2);
  await next.release();

  await broker.close();
  const successor = createAdmissionBroker({ root, oldLockPath: join(root, 'old-admission.lock'),
    ...memoryReaders, ...diskReaders, readCpuCapacity: () => 128 });
  t.after(() => successor.close());
  await successor.start();
  await holder.report({ kind: 'slot-disk-reservations', reservations: holder.reserved.diskReservations,
    request: { repoDir: root, cacheBaseDir: root, className: 'validation', resourceClass, diskScratch: scratch } });
  const afterRestart = await (await acquire(root, 10, t, { noWait: true })).admit();
  await afterRestart.release();
  await holder.release();
});

test('an idle disk below build demand can run fitting validation and gives the recovered turn back to the build',
  { ...linux, timeout: 5000 }, async t => {
    const minimumFreeBytes = 20_000_000_000;
    const validationBytes = workerDiskAdditionalBytes('validation');
    const buildBytes = 8_000_000_000;
    let availableBytes = minimumFreeBytes + 2 * validationBytes;
    const inspectDisk = request => inspectWorkerDiskBudget({ ...request, commandClass: request.className,
      observeFilesystem: () => ({ device: 'shared-device', totalBytes: 40_000_000_000, availableBytes }),
    });
    const { root } = await fixture(t, { admitDisk: inspectDisk, checkDisk: inspectDisk,
      readRotationalDisk: () => true, readCpuPressure: () => 0 });
    const scratch = join(root, 'retained-checkout');
    await mkdir(scratch, { mode: 0o700 });
    const arrivedAt = Date.now() - headReservationDelayMs - 1000;
    const build = await acquire(root, 10, t, { className: 'runtime-build', minimumFreeBytes,
      requiredAdditionalBytes: buildBytes, arrivedAt });
    const sample = () => requestAdmissionSample(root, { kind: 'sample', includeQueue: true });
    assert.equal((await sample()).headWait.check, 'disk');
    const holder = await (await acquire(root, 10, t, { resourceClass: 'focused-validation', diskScratch: scratch, noWait: true })).admit();
    const phase = await request(root, { kind: 'slot-disk-phase', address: holder.slotAddress, idle: true });
    assert.equal((await phase.next()).kind, 'admitted');
    const tooLarge = await acquire(root, 10, t, { minimumFreeBytes, requiredAdditionalBytes: validationBytes + 1,
      noWait: true });
    assert.equal((await tooLarge.next()).reason, 'HSTACK_DISK_UNAVAILABLE');
    const smaller = await acquire(root, 10, t, { minimumFreeBytes, noWait: true });
    const validation = await smaller.admit();
    assert.deepEqual((await sample()).queue.waiting.map(row => row.arrivedAt), [arrivedAt]);
    const later = await acquire(root, 10, t, { minimumFreeBytes });
    availableBytes = minimumFreeBytes + buildBytes;
    await validation.release();
    // The build now fits alone. Only the retained checkout prevents its
    // admission, so it gets the first turn when the checkout is released.
    assert.equal((await sample()).waitingCount, 2);
    await holder.release();
    const first = await build.admit();
    assert.equal((await sample()).waitingCount, 1);
    await first.release();
    await (await later.admit()).release();
  });

test('an overdue physical disk waiter lets an independent write device start', { ...linux, timeout: 5000 }, async t => {
  const clock = captureRecoveryClock(t);
  const minimumFreeBytes = 20_000_000_000;
  const additionalBytes = workerDiskAdditionalBytes('validation');
  const enoughForOne = minimumFreeBytes + additionalBytes;
  const independentRepoName = 'independent-repo';
  let sharedFreeBytes = enoughForOne - 1;
  const inspectDisk = request => inspectWorkerDiskBudget({ ...request, commandClass: request.className,
    observeFilesystem: path => basename(path) === independentRepoName
      ? { device: 'independent-device', totalBytes: 40_000_000_000, availableBytes: enoughForOne }
      : { device: 'shared-device', totalBytes: 40_000_000_000, availableBytes: sharedFreeBytes },
  });
  const { root } = await fixture(t, { admitDisk: inspectDisk, checkDisk: inspectDisk, readCpuPressure: () => 0 });
  const independentRepo = join(root, independentRepoName);
  await mkdir(independentRepo);
  const arrivedAt = Date.now() - headReservationDelayMs - 1000;
  const sample = () => requestAdmissionSample(root, { kind: 'sample', includeQueue: true });
  // Only 40 remain. A simultaneous shortage on the first device
  // must not turn its waiter into a global memory head.
  const holder = await (await acquire(root, 60, t)).admit();
  assert.deepEqual(holder.reserved.diskReservations, [{ device: 'shared-device', bytes: additionalBytes }]);
  const oldest = await acquire(root, 50, t, { minimumFreeBytes, arrivedAt });
  const laterOnShared = await acquire(root, 10, t, { minimumFreeBytes, arrivedAt: arrivedAt + 1 });
  assert.deepEqual((await sample()).queue.waiting.map(row => row.arrivedAt), [arrivedAt, arrivedAt + 1]);

  const independent = await (await acquire(root, 10, t, { minimumFreeBytes,
    repoDir: independentRepo, noWait: true })).admit();
  assert.deepEqual((await sample()).queue.waiting.map(row => row.arrivedAt), [arrivedAt, arrivedAt + 1]);

  const independentWaiter = await acquire(root, 10, t, { minimumFreeBytes, repoDir: independentRepo,
    arrivedAt: arrivedAt + 2 });
  const youngerOnIndependent = await acquire(root, 10, t, { minimumFreeBytes: minimumFreeBytes - additionalBytes,
    repoDir: independentRepo, noWait: true });
  assert.equal((await youngerOnIndependent.next()).kind, 'refused',
    'the second device also protects its own older waiter even if a smaller job would fit');
  await independent.release();
  const secondDeviceGrant = await independentWaiter.admit();

  await holder.release();
  sharedFreeBytes = enoughForOne;
  await clock.tick();
  const first = await oldest.admit();
  assert.deepEqual((await sample()).queue.waiting.map(row => row.arrivedAt), [arrivedAt + 1]);
  await first.release();
  await (await laterOnShared.admit()).release();
  await secondDeviceGrant.release();
});

test('a queued writer observes a raised host disk floor without losing its arrival', linux, async t => {
  const clock = captureRecoveryClock(t);
  let availableBytes = 8_000_000_000;
  const inspectDisk = request => inspectWorkerDiskBudget({ ...request, commandClass: request.className,
    observeFilesystem: () => ({ device: 'nl2', totalBytes: 40_000_000_000, availableBytes }) });
  const { root } = await fixture(t, { admitDisk: inspectDisk, checkDisk: inspectDisk, readCpuPressure: () => 0 });
  const arrivedAt = Date.now() - 10_000;
  const options = { minimumFreeBytes: 8_600_000_000, arrivedAt };
  const writer = await acquire(root, 10, t, options);
  const arrivals = async () => (await requestAdmissionSample(root, { kind: 'sample', includeQueue: true }))
    .queue.waiting.map(row => row.arrivedAt);
  assert.deepEqual(await arrivals(), [arrivedAt]);
  await writeFile(join(root, 'host-disk-floor-bytes'), '20000000000\n');
  availableBytes = 15_900_000_000;
  await clock.tick();
  assert.deepEqual(await arrivals(), [arrivedAt], 'the old 8.6 GB floor must not let the pending write through');
  const probe = await acquire(root, 10, t, { ...options, noWait: true });
  assert.equal((await probe.next()).reason, 'HSTACK_DISK_UNAVAILABLE');
  availableBytes = 20_000_000_000 + workerDiskAdditionalBytes('validation');
  await clock.tick();
  await (await writer.admit()).release();
});

test('physical disk capacity refuses an impossible request and keeps a recoverable one queued',
  { ...linux, timeout: 5000 }, async t => {
    const clock = captureRecoveryClock(t);
    const totalBytes = 40_000_000_000;
    const minimumFreeBytes = totalBytes - workerDiskAdditionalBytes('validation');
    let availableBytes = totalBytes - 1;
    const inspectDisk = request => inspectWorkerDiskBudget({ ...request, commandClass: request.className,
      observeFilesystem: () => ({ device: 'worker-scratch', totalBytes, availableBytes }) });
    const { root } = await fixture(t, { admitDisk: inspectDisk, checkDisk: inspectDisk, readCpuPressure: () => 0 });
    const arrivedAt = Date.now() - 10_000;
    const recoverable = await acquire(root, 10, t, { minimumFreeBytes, arrivedAt });
    const impossible = await acquire(root, 10, t, { minimumFreeBytes: minimumFreeBytes + 1, arrivedAt: arrivedAt + 1 });
    const queued = await requestAdmissionSample(root, { kind: 'sample', includeQueue: true });
    assert.deepEqual(queued.queue.waiting.map(row => row.arrivedAt), [arrivedAt],
      'reclamation can satisfy only the request whose floor plus demand fits the known total');
    const refusal = await impossible.next();
    assert.equal(refusal.kind, 'refused');
    assert.equal(refusal.reason, 'HSTACK_DISK_UNAVAILABLE');
    assert.match(refusal.cause, /total capacity/u);

    const watch = await request(root, { kind: 'watch', capacity: true });
    t.after(() => watch.socket.destroy());
    const { capacityWatchId } = await watch.next();
    const probe = await acquire(root, 10, t, { minimumFreeBytes: minimumFreeBytes + 1,
      noWait: true, capacityWatchId });
    const declined = await probe.next();
    assert.equal(declined.reason, 'HSTACK_DISK_UNAVAILABLE');
    assert.equal(declined.preGrant, true);
    assert.equal(declined.capacityWatchArmed, undefined, 'an impossible request has no recovery edge');

    availableBytes = totalBytes;
    await clock.tick();
    await (await recoverable.admit()).release();
  });

test('a no-wait disk reservation refusal wakes when its holder idles without exiting', { ...linux, timeout: 5000 }, async t => {
  const totalBytes = 40_000_000_000;
  let availableBytes = 22_500_000_000;
  const inspectDisk = request => inspectWorkerDiskBudget({ ...request, commandClass: request.resourceClass,
    observeFilesystem: () => ({ device: 'worker-scratch', totalBytes, availableBytes }) });
  const { root } = await fixture(t, { admitDisk: inspectDisk, checkDisk: inspectDisk });
  const scratch = join(root, 'render-scratch');
  await mkdir(scratch, { mode: 0o700 });
  const options = { resourceClass: 'gate-entry-loads', minimumFreeBytes: 20_000_000_000 };
  const holder = await (await acquire(root, 10, t, { ...options, diskScratch: scratch })).admit();
  const watch = await request(root, { kind: 'watch', capacity: true });
  t.after(() => watch.socket.destroy());
  const { capacityWatchId } = await watch.next();
  const initial = await requestAdmissionSample(root);
  assert.equal(initial.activeCount, 1);
  assert.equal(initial.waitingCount, 0);

  const refused = await (await acquire(root, 10, t, { ...options, noWait: true, capacityWatchId })).next();
  assert.equal(refused.kind, 'refused');
  assert.equal(refused.preGrant, true);
  assert.equal(refused.reason, 'HSTACK_DISK_UNAVAILABLE');
  assert.equal(refused.waitingFor, 'disk');
  assert.equal(refused.capacityWatchArmed, true);
  assert.equal(refused.capacityReason, 'disk');

  availableBytes = options.minimumFreeBytes - 1;
  const exhausted = await (await acquire(root, 10, t, { ...options, noWait: true, capacityWatchId })).next();
  assert.equal(exhausted.reason, 'HSTACK_DISK_UNAVAILABLE');
  assert.equal(exhausted.waitingFor, undefined, 'physical shortfall cannot be retried on a reservation change');
  assert.equal(exhausted.capacityWatchArmed, true);
  assert.equal(exhausted.capacityReason, 'disk');

  const phase = await request(root, { kind: 'slot-disk-phase', address: holder.slotAddress, idle: true });
  assert.equal((await phase.next()).kind, 'admitted');
  // The actual disk owner still refuses while physical space is below the
  // floor, even though its reservation has gone idle.
  availableBytes = 22_500_000_000;
  assert.deepEqual(await watch.next(), { kind: 'sample', capacityChanged: true, capacityReason: 'disk',
    capacityWatchId, capacityWatchSequence: 1 });
  const wake = await requestAdmissionSample(root);
  assert.equal(wake.activeCount, initial.activeCount);
  assert.equal(wake.waitingCount, initial.waitingCount);
  const next = await (await acquire(root, 10, t, { ...options, noWait: true })).admit();
  await next.release();
  await holder.release();
});

test('a shared disk watch wakes only the offers that fit and retains larger writes', linux, async t => {
  const clock = captureRecoveryClock(t);
  let availableBytes = 18_000_000_000;
  const inspectDisk = request => inspectWorkerDiskBudget({ ...request, commandClass: 'validation',
    observeFilesystem: () => ({ device: 'worker-scratch', totalBytes: 60_000_000_000, availableBytes }) });
  const { root } = await fixture(t, { admitDisk: inspectDisk, checkDisk: inspectDisk });
  const watch = await request(root, { kind: 'watch', capacity: true });
  t.after(() => watch.socket.destroy());
  const { capacityWatchId } = await watch.next();
  for (const [capacityOfferId, minimumFreeBytes] of [['large', 30_000_000_000], ['small', 20_000_000_000]]) {
    const refused = await (await acquire(root, 10, t, { noWait: true, capacityWatchId, capacityOfferId, minimumFreeBytes })).next();
    assert.equal(refused.capacityReason, 'disk');
  }
  availableBytes = 29_000_000_000;
  await clock.tick();
  assert.deepEqual((await watch.next()).capacityOfferIds, ['small']);
  availableBytes = 40_000_000_000;
  await clock.tick();
  assert.deepEqual((await watch.next()).capacityOfferIds, ['large']);
});

test('a disk watch pass observes each filesystem once across distinct retired scratch names', linux, async t => {
  const clock = captureRecoveryClock(t);
  const { root } = await fixture(t, {
    admitDisk: request => inspectWorkerDiskBudget({ ...request, commandClass: 'validation' }),
    checkDisk: request => inspectWorkerDiskBudget({ ...request, commandClass: 'validation' }),
  });
  const primary = fs.statSync(root).dev;
  const secondary = fs.statSync('/dev/shm').dev;
  if (primary === secondary) return t.skip('requires an independent scratch filesystem');
  const free = new Map([[primary, 18_000_000], [secondary, 18_000_000]]);
  const reads = [];
  let primaryUnavailable = false;
  const originalSpawn = spawnSync;
  t.mock.method(childProcessForDisk, 'spawnSync', (command, args, options) => {
    if (command !== 'df') return originalSpawn(command, args, options);
    const device = fs.statSync(args.at(-1)).dev;
    reads.push(device);
    if (device === primary && primaryUnavailable) return { status: 1 };
    return { status: 0, stdout: `Filesystem 1024-blocks Used Available Capacity Mounted on\nfixture 40000000 0 ${free.get(device)} 0% /\n` };
  });
  const nativeRead = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (path, ...args) =>
    path === '/proc/self/mounts' ? '/dev/root / ext4 rw 0 0\n' : nativeRead(path, ...args));
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const subscribe = async () => {
    const watch = await request(root, { kind: 'watch', capacity: true });
    t.after(() => watch.socket.destroy());
    const { capacityWatchId } = await watch.next();
    return { ...watch, capacityWatchId };
  };
  const shared = await subscribe();
  const otherMount = await subscribe();
  const arm = async (watch, diskScratch) => {
    const refused = await (await acquire(root, 10, t, { noWait: true, diskScratch,
      minimumFreeBytes: 20_000_000_000, capacityWatchId: watch.capacityWatchId })).next();
    assert.equal(refused.capacityReason, 'disk');
  };
  for (let index = 0; index < 100; index += 1) await arm(shared, join(root, 'retired-' + index));
  await arm(otherMount, '/dev/shm/retired-other-mount');

  reads.length = 0;
  await clock.tick();
  assert.equal(reads.length, 2, 'one physical observation on each of two filesystems');
  assert.deepEqual(reads, [primary, secondary]);

  let otherWoke = false;
  const otherEdge = otherMount.next().then(edge => { otherWoke = true; return edge; });
  let sharedWoke = false;
  const sharedEdge = shared.next().then(edge => { sharedWoke = true; return edge; });
  reads.length = 0;
  primaryUnavailable = true;
  free.set(secondary, 40_000_000);
  await clock.tick();
  await requestAdmissionSample(root);
  assert.deepEqual(reads, [primary], 'an unreadable required mount is observed once per pass');
  assert.equal(sharedWoke || otherWoke, false, 'unavailable primary does not wake either request');

  primaryUnavailable = false;
  free.set(secondary, 18_000_000);
  free.set(primary, 40_000_000);
  await clock.tick();
  assert.equal((await sharedEdge).capacityReason, 'disk');
  await requestAdmissionSample(root);
  assert.equal(otherWoke, false, 'the second mount must independently recover');
  free.set(secondary, 40_000_000);
  await clock.tick();
  assert.equal((await otherEdge).capacityReason, 'disk');
});

test('a no-wait offer reports a competing disk reservation found at ready', linux, async t => {
  const totalBytes = 40_000_000_000;
  let availableBytes = totalBytes;
  const inspectDisk = request => inspectWorkerDiskBudget({ ...request, commandClass: request.resourceClass,
    observeFilesystem: () => ({ device: 'worker-scratch', totalBytes, availableBytes }) });
  const { root } = await fixture(t, { admitDisk: inspectDisk, checkDisk: inspectDisk });
  const options = { resourceClass: 'gate-entry-loads', minimumFreeBytes: 20_000_000_000 };
  const holder = await (await acquire(root, 10, t, options)).admit();
  const offer = await acquire(root, 10, t, { ...options, noWait: true });
  const { admitted: refused } = await offer.admit(() => { availableBytes = 22_500_000_000; }, 'refused');
  assert.equal(refused.preGrant, true);
  assert.equal(refused.reason, 'HSTACK_DISK_UNAVAILABLE');
  assert.equal(refused.waitingFor, 'disk');
  assert.equal((await requestAdmissionSample(root)).activeCount, 1);
  await holder.release();
});

test('a capacity watcher distinguishes its own refused offer from a separate blocker retiring', linux, async t => {
  const { root } = await fixture(t);
  const watch = await request(root, { kind: 'watch', capacity: true });
  t.after(() => watch.socket.destroy());
  const { capacityWatchId } = await watch.next();
  const unrelated = await request(root, { kind: 'watch', capacity: true });
  t.after(() => unrelated.socket.destroy());
  assert.equal((await unrelated.next()).capacityChanged, false);

  const offer = await acquire(root, 70, t, { noWait: true });
  const blocked = await (await acquire(root, 70, t, { noWait: true, capacityWatchId })).next();
  assert.equal(blocked.capacityWatchArmed, true);
  assert.equal(blocked.capacityReason, 'memory');
  assert.equal(blocked.reason, 'HSTACK_MEMORY_BUSY');
  const reserved = await offer.next();
  assert.equal(reserved.kind, 'reserved');
  offer.socket.write(JSON.stringify({ kind: 'resources-busy' }) + '\n');
  const refusal = await offer.next();
  assert.equal(refusal.reason, 'HSTACK_WORKSPACE_RESOURCE_BUSY');
  assert.equal(refusal.preGrant, true);

  const change = await watch.next();
  assert.deepEqual(change, { kind: 'sample', capacityChanged: true, capacityReason: 'slot',
    capacityWatchId, capacityWatchSequence: 1, retiredOfferSlotId: blocked.blockingOfferSlotId });
  unrelated.socket.write(JSON.stringify({ kind: 'sample' }) + '\n');
  assert.equal((await unrelated.next()).activeCount, 0);
  assert.ok(change.retiredOfferSlotId);
  assert.equal(refusal.blockingOfferSlotId, undefined);
  // The already-open stream supplies a barrier after the offer and refusal.
  // Neither transition should publish a generic capacity wake to any observer.
  watch.socket.write(JSON.stringify({ kind: 'sample' }) + '\n');
  assert.equal((await watch.next()).capacityChanged, undefined);
  const next = await (await acquire(root, 70, t, { noWait: true })).admit();
  await next.release();
});

test('capacity watch keeps a separate holder release while a no-wait offer retires', linux, async t => {
  const { root } = await fixture(t);
  const holder = await (await acquire(root, 35, t)).admit();
  const watch = await request(root, { kind: 'watch', capacity: true });
  t.after(() => watch.socket.destroy());
  const { capacityWatchId } = await watch.next();
  assert.equal((await requestAdmissionSample(root)).activeCount, 1);

  const offer = await acquire(root, 35, t, { noWait: true });
  const reserved = await offer.next();
  assert.equal(reserved.kind, 'reserved');
  const refused = await (await acquire(root, 65, t, { noWait: true, capacityWatchId })).next();
  assert.equal(refused.capacityReason, 'memory');
  assert.equal(refused.blockingOfferSlotId, undefined);
  await holder.release();
  // The no-wait offer is still held here. A real release must wake the watcher
  // even though the number of held slots is back at its previous value.
  assert.deepEqual(await watch.next(), { kind: 'sample', capacityChanged: true, capacityReason: 'memory',
    capacityWatchId, capacityWatchSequence: 1 });
  const release = await requestAdmissionSample(root);
  assert.equal(release.unreservedMemoryKiB, 65);
  offer.socket.write(JSON.stringify({ kind: 'resources-busy' }) + '\n');
  const refusal = await offer.next();
  assert.equal(refusal.preGrant, true);
  assert.equal(refusal.blockingOfferSlotId, undefined);
  watch.socket.write(JSON.stringify({ kind: 'sample' }) + '\n');
  assert.equal((await watch.next()).capacityChanged, undefined);
});

test('capacity watch crosses the younger memory bound and reconnect has a fresh baseline', { ...linux, timeout: 5000 }, async t => {
  const clock = captureRecoveryClock(t);
  const gib = 1024 * 1024;
  let availableMemoryKiB = 0.75 * gib;
  const { root } = await fixture(t, { readMemory: () => ({ availableMemoryKiB, totalMemoryKiB: 8 * gib }) });
  const watch = await request(root, { kind: 'watch', capacity: true });
  t.after(() => watch.socket.destroy());
  const { capacityWatchId, capacityChanged } = await watch.next();
  assert.equal(capacityChanged, false);
  assert.equal(typeof capacityWatchId, 'string');
  const attempt = async (floorKiB, id = capacityWatchId) =>
    (await acquire(root, floorKiB, t, { noWait: true, capacityWatchId: id })).next();
  for (const demand of [3 * gib, gib, gib]) {
    const refused = await attempt(demand);
    assert.equal(refused.reason, 'HSTACK_MEMORY_BUSY');
    assert.equal(refused.preGrant, true);
    assert.equal(refused.capacityWatchArmed, true);
    assert.equal(refused.capacityReason, 'memory');
  }

  availableMemoryKiB = 0.875 * gib;
  await clock.tick();
  watch.socket.write(JSON.stringify({ kind: 'sample' }) + '\n');
  assert.equal((await watch.next()).capacityChanged, undefined);
  // sample ends the connection. Rebind once without synthesizing an edge.
  const reconnected = await request(root, { kind: 'watch', capacity: true });
  t.after(() => reconnected.socket.destroy());
  const baseline = await reconnected.next();
  assert.equal(baseline.capacityChanged, false);
  assert.notEqual(baseline.capacityWatchId, capacityWatchId);
  const stale = await attempt(gib);
  assert.equal(stale.reason, 'HSTACK_CAPACITY_WATCH_STALE');
  assert.equal(stale.preGrant, true);
  assert.equal(stale.capacityWatchArmed, undefined);
  for (const demand of [3 * gib, gib, gib]) {
    assert.equal((await attempt(demand, baseline.capacityWatchId)).capacityWatchArmed, true);
  }

  availableMemoryKiB = 1.5 * gib;
  await clock.tick();
  assert.deepEqual(await reconnected.next(), { kind: 'sample', capacityChanged: true, capacityReason: 'memory',
    capacityWatchId: baseline.capacityWatchId, capacityWatchSequence: 1 });
  assert.equal((await attempt(3 * gib, baseline.capacityWatchId)).reason, 'HSTACK_MEMORY_BUSY');
  const start = await (await acquire(root, gib, t, { noWait: true, capacityWatchId: baseline.capacityWatchId })).admit();
  assert.equal((await requestAdmissionSample(root)).activeCount, 1);
  reconnected.socket.write(JSON.stringify({ kind: 'sample' }) + '\n');
  assert.equal((await reconnected.next()).capacityChanged, undefined);
  await start.release();
});

test('named memory recovery can clear a refusal while its provisional blocker keeps running', { ...linux, timeout: 5000 }, async t => {
  const clock = captureRecoveryClock(t);
  let availableMemoryKiB = 55;
  const { root } = await fixture(t, { readMemory: () => ({ availableMemoryKiB, totalMemoryKiB: 100 }) });
  const watch = await request(root, { kind: 'watch', capacity: true });
  t.after(() => watch.socket.destroy());
  const { capacityWatchId } = await watch.next();
  const first = await acquire(root, 40, t, { noWait: true });
  const contend = () => acquire(root, 30, t, { noWait: true, capacityWatchId });
  const refused = await (await contend()).next();
  const running = await first.admit();
  assert.equal(refused.blockingOfferSlotId, running.admitted.slotId);
  assert.equal(refused.capacityReason, 'memory');
  availableMemoryKiB = 80;
  await clock.tick();
  const edge = await watch.next();
  assert.equal(edge.capacityReason, 'memory');
  const second = await (await contend()).admit();
  assert.equal((await requestAdmissionSample(root)).activeCount, 2);
  await second.release();
  await running.release();
});

test('broker orders capacity edges against the refusal that armed them across sockets', { ...linux, timeout: 5000 }, async t => {
  const clock = captureRecoveryClock(t);
  let availableMemoryKiB = 20;
  const { root } = await fixture(t, { readMemory: () => ({ availableMemoryKiB, totalMemoryKiB: 100 }) });
  const watch = await request(root, { kind: 'watch', capacity: true });
  t.after(() => watch.socket.destroy());
  const { capacityWatchId, capacityWatchSequence } = await watch.next();
  const refuse = async floor => (await acquire(root, floor, t, { noWait: true, capacityWatchId })).next();

  const low = await refuse(30);
  availableMemoryKiB = 40;
  await clock.tick();
  const high = await refuse(50);
  // Read the older edge after the newest refusal, like a controller whose
  // watch relay and launched attempt complete in the opposite order.
  const olderEdge = await watch.next();
  assert.equal(low.capacityWatchSequence, capacityWatchSequence);
  assert.ok(olderEdge.capacityWatchSequence > low.capacityWatchSequence);
  assert.equal(olderEdge.capacityWatchSequence, high.capacityWatchSequence);
  availableMemoryKiB = 60;
  await clock.tick();
  const newerEdge = await watch.next();
  assert.ok(newerEdge.capacityWatchSequence > high.capacityWatchSequence);
});

test('one memory edge retires the old pass before another first-fit pass rearms', { ...linux, timeout: 5000 }, async t => {
  const clock = captureRecoveryClock(t);
  let availableMemoryKiB = 20;
  const { root } = await fixture(t, { readMemory: () => ({ availableMemoryKiB, totalMemoryKiB: 100 }) });
  const watch = await request(root, { kind: 'watch', capacity: true });
  t.after(() => watch.socket.destroy());
  const { capacityWatchId } = await watch.next();
  const attempt = floor => acquire(root, floor, t, { noWait: true, capacityWatchId });
  for (let pass = 1; pass <= 4; pass += 1) {
    availableMemoryKiB = 20;
    assert.equal((await (await attempt(75)).next()).capacityReason, 'memory');
    assert.equal((await (await attempt(30)).next()).capacityReason, 'memory');
    availableMemoryKiB = 50;
    await clock.tick();
    const edge = await watch.next();
    assert.equal(edge.capacityWatchSequence, pass);
    if (pass === 4) {
      // The old request was withdrawn and the young one went to an alternate
      // worker. Neither will rearm on this worker after the latest edge.
      break;
    }
    const younger = await (await attempt(30)).admit();
    await younger.release();
  }
  availableMemoryKiB = 100;
  await clock.tick();
  watch.socket.write(JSON.stringify({ kind: 'sample' }) + '\n');
  assert.equal((await watch.next()).capacityChanged, undefined, 'covered refusals cannot outlive their delivered pass');
});

test('a mixed capacity wake retains live offers and cancels one even when arrivals are identical', { ...linux, timeout: 5000 }, async t => {
  const clock = captureRecoveryClock(t);
  let availableMemoryKiB = 20;
  const { root, broker } = await fixture(t, { cpuCores: 1,
    readMemory: () => ({ availableMemoryKiB, totalMemoryKiB: 100 }) });
  const scoped = await request(root, { kind: 'watch', capacity: true });
  const legacy = await request(root, { kind: 'watch', capacity: true });
  t.after(() => { scoped.socket.destroy(); legacy.socket.destroy(); });
  const { capacityWatchId } = await scoped.next();
  const legacyId = (await legacy.next()).capacityWatchId;
  const arrivedAt = Date.now();
  const attempt = async (floor, id, capacityOfferId) => (await acquire(root, floor, t, {
    noWait: true, capacityWatchId: id, arrivedAt, capacityOfferId,
  })).next();

  for (const [floor, id] of [[30, 'small-a'], [30, 'small-b'], [65, 'cancelled'], [65, 'large']]) {
    const refusal = await attempt(floor, capacityWatchId, id);
    assert.equal(refusal.capacityReason, 'memory');
    assert.equal(refusal.capacityWatchSequence, 0);
  }
  assert.equal((await attempt(30, legacyId)).capacityReason, 'memory');

  availableMemoryKiB = 50;
  await clock.tick();
  const first = await scoped.next();
  assert.deepEqual(first.capacityOfferIds, ['small-a', 'small-b']);
  assert.equal(first.capacityWatchSequence, 1);
  const old = await legacy.next();
  assert.equal(old.capacityReason, 'memory');
  assert.equal(old.capacityOfferIds, undefined);
  assert.equal(old.capacityWatchSequence, 1);

  const holder = await (await acquire(root, 1, t, { cpuCost: 1 })).admit();
  const barrier = await (await acquire(root, 30, t, { cpuCost: 1, noWait: true, queueFirst: true, capacityWatchId,
    capacityHeadId: 'protected-barrier' })).next();
  assert.equal(barrier.reason, 'HSTACK_CPU_BUSY');
  assert.equal(barrier.capacityHeadHeld, true);
  assert.equal(broker.status().waitingCount, 1);
  const drop = capacityHeadId => JSON.stringify({ kind: 'drop-capacity-head', capacityHeadId }) + '\n';
  scoped.socket.write(drop('cancelled') + drop('protected-barrier'));
  // Both withdrawals share a socket. The protected head disappearing proves
  // the earlier observation withdrawal was processed before free memory rises.
  while (broker.status().waitingCount !== 0) await new Promise(resolve => setImmediate(resolve));
  availableMemoryKiB = 100;
  await holder.release();
  const second = await scoped.next();
  assert.deepEqual(second.capacityOfferIds, ['large'], 'the remaining same-arrival offer wakes without being resubmitted');
  assert.equal(second.capacityWatchSequence, 2);
});

test('a typecheck can use over half of host memory up to the emergency level', linux, async t => {
  const gib = 1024 * 1024;
  const { root } = await fixture(t, {
    readMemory: () => ({
      availableMemoryKiB: 32 * gib, totalMemoryKiB: 32 * gib,
      hostAvailableMemoryKiB: 32 * gib, hostTotalMemoryKiB: 32 * gib,
    }),
  });
  const options = { className: 'compilation', resourceClass: 'compilation', component: '.',
    entry: 'node combined1-tests/typecheck-packages.mjs' };
  const roomKiB = 32 * gib - Math.ceil(32 * gib * 0.15);
  const oversized = await acquire(root, roomKiB + 1, t, options);
  const result = await oversized.next();
  assert.equal(result.kind, 'refused');
  assert.equal(result.reason, 'HSTACK_MEMORY_CAPACITY');
  const boundary = await (await acquire(root, roomKiB, t, options)).admit();
  assert.equal(boundary.reserved.floorKiB, roomKiB);
  await boundary.release();
  const validation = await (await acquire(root, 17 * gib, t)).admit();
  await validation.release();
});

test('a successor waits for the disk reservation carried by a retained slot', { ...linux, timeout: 6000 }, async t => {
  const diskOptions = request => ({ ...request, commandClass: request.resourceClass,
    observeFilesystem: () => ({ device: 'worker-scratch', totalBytes: 40_000_000_000, availableBytes: 22_500_000_000 }) });
  const admitDisk = request => admitWorkerDiskBudget(diskOptions(request));
  const checkDisk = request => inspectWorkerDiskBudget(diskOptions(request));
  const { root, broker, memoryReaders } = await fixture(t, { admitDisk, checkDisk });
  const options = { resourceClass: 'gate-entry-loads', minimumFreeBytes: 20_000_000_000 };
  const holder = await (await acquire(root, 10, t, options)).admit();
  await broker.close();

  const successor = createAdmissionBroker({ root, oldLockPath: join(root, 'old-admission.lock'),
    ...memoryReaders, readCpuCapacity: () => 128, admitDisk, checkDisk });
  t.after(() => successor.close());
  await successor.start();
  const second = await acquire(root, 10, t, options);
  assert.equal((await requestAdmissionSample(root)).waitingCount, 1, 'a pending recovered disk charge blocks a second offer');

  await holder.report({ kind: 'slot-disk-reservations', reservations: holder.reserved.diskReservations });
  assert.equal((await requestAdmissionSample(root)).waitingCount, 1, 'both reservations do not fit on the same filesystem');
  await holder.release();
  await (await second.admit()).release();
});

test('a Git-dispatched gate without its ranked disk floor is refused', linux, async t => {
  const { root } = await fixture(t);
  const client = await acquire(root, 10, t, { resourceClass: 'gate-entry-loads', requireDiskFloor: true });
  const result = await client.next();
  assert.equal(result.kind, 'refused');
  assert.equal(result.reason, 'HSTACK_INVALID_ADMISSION');
});

test('a no-wait request refuses if its write filesystem becomes exhausted at ready', linux, async t => {
  const totalBytes = workerDiskAdditionalBytes('validation');
  let availableBytes = totalBytes;
  const diskOptions = request => ({ ...request, commandClass: request.className,
    observeFilesystem: () => ({ device: 'fixture', totalBytes, availableBytes }) });
  const { root } = await fixture(t, {
    admitDisk: request => admitWorkerDiskBudget(diskOptions(request)),
    checkDisk: request => inspectWorkerDiskBudget(diskOptions(request)),
  });
  const waiter = await acquire(root, 60, t, { noWait: true });
  const refused = await waiter.admit(() => { availableBytes = 0; }, 'refused');
  assert.equal(refused.admitted.reason, 'HSTACK_DISK_UNAVAILABLE');
  assert.equal((await requestAdmissionSample(root)).activeCount, 0);

  availableBytes = totalBytes;
  const retry = await (await acquire(root, 60, t)).admit();
  await retry.release();
});

test('arrival samples memory once after canonical disk reclamation settles', linux, async t => {
  // The recovered fixture filesystem must satisfy validation scratch demand
  // before this case can exercise the following memory admission decision.
  const capacityBytes = workerDiskAdditionalBytes('validation');
  let availableMemoryKiB = 100;
  let inspections = 0;
  const { root, broker } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB, totalMemoryKiB: 100 }),
    // Keep disk policy and reclamation real. Only df's filesystem observation
    // and /proc's physical memory observation are substituted OS boundaries.
    admitDisk: request => admitWorkerDiskBudget({ ...request, commandClass: request.className,
      scratchRoot: request.repoDir, observeFilesystem: () => {
        inspections += 1;
        if (inspections > 1) availableMemoryKiB = 20;
        return { device: 'private-fixture', totalBytes: capacityBytes, availableBytes: inspections === 1 ? 0 : capacityBytes };
      } }),
  });
  const client = await request(root, { kind: 'acquire', className: 'validation', floorKiB: 50,
    pid: process.pid, repoDir: root, cacheBaseDir: join(root, 'cache', 'store'), locks: [], noWait: true });
  t.after(() => client.socket.destroy());
  const result = await client.next();
  assert.ok(inspections >= 2, 'the canonical low-disk branch must reclaim then reobserve');
  assert.equal(result.kind, 'refused');
  assert.equal(result.reason, 'HSTACK_MEMORY_BUSY');
  assert.equal(broker.status().sampleCount, 2, 'one startup sample and one settled-arrival sample');
});

test('a new workspace resource can be offered before its canonical client creates the parent directory', linux, async t => {
  const { root } = await fixture(t);
  const client = await acquire(root, 10, t, { locks: [{ path: join(root, 'new-publication', 'build.lock') }] });
  const reserved = await client.next();
  assert.equal(reserved.kind, 'reserved');
  client.socket.destroy();
});

test('canonical publication priority release wakes a blocked request even when the lock file is absent', linux, async t => {
  const clock = captureRecoveryClock(t);
  const activeCatchUps = clock.active;
  const { root, broker } = await fixture(t);
  assert.equal(activeCatchUps.size, 0, 'an idle broker schedules no resource catch-up');
  const locks = [{ path: join(root, 'publication.lock') }];
  const priority = createWorkspaceBundleLockPriorityScope({ resources: locks });
  priority.activate();
  t.after(() => priority.dispose());
  const client = await acquire(root, 10, t, { locks });
  assert.equal((await client.next()).kind, 'reserved');
  const busy = await tryWorkspaceBuildResources({ locks });
  assert.equal(busy.acquired, false);
  client.socket.write(JSON.stringify({ kind: 'resources-busy' }) + '\n');
  const barrier = await request(root, { kind: 'sample' });
  await barrier.next();
  barrier.socket.destroy();
  const samples = broker.status().sampleCount;
  assert.equal(activeCatchUps.size, 1, 'resource contention uses one broker-owned catch-up');
  const [catchUp] = activeCatchUps.values();
  await catchUp();
  assert.equal(broker.status().sampleCount, samples, 'unchanged catch-up performs zero capacity samples');
  priority.dispose();
  let resources;
  const held = await client.admit(async () => {
    resources = await tryWorkspaceBuildResources({ locks });
    assert.equal(resources.acquired, true);
    t.after(() => resources.release());
  });
  try {
    assert.equal(activeCatchUps.size, 0, 'admission withdraws catch-up when no blocked consumer remains');
    assert.equal(broker.status().sampleCount, samples + 1);
  } finally {
    await held.release();
    await resources.release();
  }
});

test('an unrelated arrival never reoffers unchanged blocked publication demand', linux, async t => {
  const { root, broker } = await fixture(t);
  const locks = [{ path: join(root, 'publication.lock') }];
  const priority = createWorkspaceBundleLockPriorityScope({ resources: locks });
  priority.activate();
  t.after(() => priority.dispose());
  const blocked = await acquire(root, 70, t, { locks });
  assert.equal((await blocked.next()).kind, 'reserved');
  assert.equal((await tryWorkspaceBuildResources({ locks })).acquired, false);
  blocked.socket.write(JSON.stringify({ kind: 'resources-busy' }) + '\n');
  while (broker.status().activeCount !== 0) await new Promise(setImmediate);
  const unrelated = await acquire(root, 40, t);
  await unrelated.admit();
  const follower = await acquire(root, 20, t);
  await follower.admit();
  assert.equal(broker.status().activeCount, 2,
    'a publication-blocked head must reserve no memory even when its floor exceeds remaining memory');
  assert.equal(broker.status().waitingCount, 1, 'publication demand stays blocked until its own resource changes');
});

test('publication demand cannot reserve a head floor before its first resource offer', linux, async t => {
  const { root, broker } = await fixture(t);
  const holder = await acquire(root, 60, t);
  await holder.admit();
  const locks = [{ path: join(root, 'publication.lock') }];
  const publication = await tryWorkspaceBuildResources({ locks });
  assert.equal(publication.acquired, true);
  try {
    const observedAcquire = async (floorKiB, extra) => {
      const samples = broker.status().sampleCount;
      const client = await acquire(root, floorKiB, t, extra);
      // Capacity observation completes before drain in the same broker turn.
      // Wait for that published progress rather than another socket's query.
      while (broker.status().sampleCount === samples) await new Promise(setImmediate);
      return client;
    };
    await observedAcquire(70, { locks });
    assert.equal(broker.status().unreservedMemoryKiB, 40,
      'a publication-blocked head must not reduce the placement budget');
    const follower = await observedAcquire(20);
    const audited = await requestAdmissionSample(root, { kind: 'sample', includeQueue: true });
    assert.deepEqual(audited.queue.waiting.map(row => row.waitCheck), ['publication-blocked'],
      'a known publication block takes precedence over the earlier slice check');
    assert.equal(broker.status().activeCount, 2,
      'a head whose publication resource is unavailable must leave memory for admissible work');
    await follower.admit();
  } finally {
    await publication.release();
  }
});

test('connections during startup wait for the recovered initial capacity observation', linux, async t => {
  const root = await mkdtemp('/tmp/happier-broker-start-');
  let releaseMemory;
  let readingMemory;
  const reading = new Promise(resolve => { readingMemory = resolve; });
  const memory = new Promise(resolve => { releaseMemory = resolve; });
  const broker = createAdmissionBroker({ root, oldLockPath: join(root, 'old-admission.lock'), sampleResources: ({ slots }) => readAdmissionMemorySample({ slots,
    readProcesses: () => new Map(), readMemory: () => { readingMemory(); return memory; } }) });
  t.after(async () => { await broker.close(); await rm(root, { recursive: true, force: true }); });
  const starting = broker.start();
  await reading;
  const held = spawnSync('flock', ['--nonblock', '--exclusive', join(root, 'broker-start.lock'), '/bin/true'], { stdio: 'ignore' });
  assert.equal(held.status, 1, 'the original broker FD must retain the startup lock after the flock child exits');
  const client = await request(root, { kind: 'sample' });
  const response = client.next();
  await new Promise(setImmediate);
  releaseMemory({ availableMemoryKiB: 100, totalMemoryKiB: 100 });
  await starting;
  const released = spawnSync('flock', ['--nonblock', '--exclusive', join(root, 'broker-start.lock'), '/bin/true'], { stdio: 'ignore' });
  assert.equal(released.status, 0, 'the kernel lock ends at startup, before admission decisions');
  assert.equal((await response).availableMemoryKiB, 100);
  client.socket.destroy();
});

test('scoped admission credits its working set without a process census or adding back waiters', async () => {
  const sample = await readAdmissionMemorySample({
    slots: [{ pid: 10, floorKiB: 80, scopeWorkingSetKiB: 55 }],
    readProcesses: () => assert.fail('known admission scopes must not scan unrelated processes'),
    readMemory: () => ({ availableMemoryKiB: 40, totalMemoryKiB: 200 }),
  });
  assert.equal(sample.reservedMemoryKiB, 80);
  assert.equal(sample.residentMemoryKiB, 55);
  assert.equal(sample.unreservedMemoryKiB, 15);
  assert.equal(sample.unscopedCensusRoots, 0);
});

for (const unreadableScopeStat of [false, true]) test(unreadableScopeStat
  ? 'an unreadable sibling scope sample cannot give the other package the whole resident credit'
  : 'independent packages in the same worker scope cannot both spend its resident memory', linux, async t => {
  const firstPid = 41001;
  const secondPid = 41002;
  const scope = `/user.slice/user-${process.getuid()}.slice/user@${process.getuid()}.service/happier.slice/happier-jobs.slice/happier-jobs-41000-1.scope`;
  const memoryStat = `/sys/fs/cgroup${scope}/memory.stat`;
  function readCgroup(pid, path) {
    if (path === `/proc/${firstPid}/cgroup` || path === `/proc/${secondPid}/cgroup`) return `0::${scope}\n`;
    if (path === '/proc/self/cgroup') return '0::/\n';
    assert.equal(path, memoryStat);
    if (unreadableScopeStat && pid === secondPid) throw Object.assign(new Error('scope stat unavailable'), { code: 'ENOENT' });
    return 'anon 20480\nshmem 3072\nkernel 2048\n';
  }
  let availableMemoryKiB = 100;
  const { root } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB, totalMemoryKiB: 200 }),
    readProcesses: () => new Map([
      [firstPid, { pid: firstPid, parentPid: 41000, pssKiB: 12 }],
      [secondPid, { pid: secondPid, parentPid: 41000, pssKiB: 13 }],
    ]),
    readSlotWorkingSetKiB: (pid, _read, onScope) => admissionMemory.readProcessJobScopeWorkingSetKiB(pid, path => readCgroup(pid, path), onScope),
  });
  const first = await (await acquire(root, 40, t, { className: 'package-dist', cpuCost: 1, pid: firstPid })).start();
  const second = await (await acquire(root, 40, t, { className: 'package-dist', cpuCost: 1, pid: secondPid })).start();
  availableMemoryKiB = 61;
  const oversized = await acquire(root, 7, t, { cpuCost: 1, noWait: true });
  assert.equal((await oversized.next()).reason, 'HSTACK_MEMORY_BUSY');
  const budget = await requestAdmissionSample(root);
  assert.equal(budget.residentMemoryKiB, 25);
  assert.equal(budget.reservedMemoryKiB, 80);
  assert.equal(budget.unreservedMemoryKiB, 6);
  const fitting = await (await acquire(root, 6, t, { cpuCost: 1, noWait: true })).admit();
  await fitting.release();
  await second.release();
  await first.release();
});

test('resident descendants offset floors once, including overlapping ancestor slots', async () => {
  const sample = await readAdmissionMemorySample({ slots: [{ pid: 10, floorKiB: 80 }, { pid: 11, floorKiB: 30 }],
    readMemory: () => ({ availableMemoryKiB: 40, totalMemoryKiB: 200 }),
    readProcesses: () => new Map([[10, { pid: 10, parentPid: 1, pssKiB: 20 }],
      [11, { pid: 11, parentPid: 10, pssKiB: 30 }], [12, { pid: 12, parentPid: 11, pssKiB: 10 }]]) });
  assert.equal(sample.reservedMemoryKiB, 120);
  assert.equal(sample.unscopedCensusRoots, 2);
  assert.equal(sample.unreservedMemoryKiB, 0);
  assert.equal(sample.achievableMemoryKiB, 100);
  const exceeded = await readAdmissionMemorySample({ slots: [{ pid: 10, floorKiB: 80 }],
    readMemory: () => ({ availableMemoryKiB: 0, totalMemoryKiB: 100 }),
    readProcesses: () => new Map([[10, { pid: 10, parentPid: 1, pssKiB: 100 }]]) });
  assert.equal(exceeded.unreservedMemoryKiB, 0);
  const sharedRss = await readAdmissionMemorySample({ slots: [{ pid: 10, floorKiB: 80 }],
    readMemory: () => ({ availableMemoryKiB: 20, totalMemoryKiB: 100 }),
    readProcesses: () => new Map([[10, { pid: 10, parentPid: 1, pssKiB: null, rssKiB: 80 }]]) });
  assert.equal(sharedRss.unreservedMemoryKiB, 0);
  assert.equal(sharedRss.creditedResidentMemoryKiB, 0);
  assert.deepEqual([...sharedRss.slotRssKiB], [[10, 80]], 'calibration records tree RSS independently of admission PSS credit');
});


test('host admission reports swapped-out pages and Shmem without charging them against live memory again', linux, async t => {
  const gib = 1024 * 1024;
  let swapFree = 12 * gib;
  let swapCached = 0;
  let meminfoReads = 0;
  const read = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (path, ...args) => {
    if (path === '/proc/meminfo') {
      meminfoReads += 1;
      return `MemTotal: ${100 * gib} kB\nMemAvailable: ${30 * gib} kB\nShmem: ${35 * gib} kB\n`
        + `SwapTotal: ${12 * gib} kB\nSwapFree: ${swapFree} kB\nSwapCached: ${swapCached} kB\n`;
    }
    if (typeof path === 'string' && path.endsWith('/happier-jobs.slice/memory.pressure')) {
      return 'full avg10=0.00 avg60=0.00 avg300=0.00 total=9000\n';
    }
    if (typeof path === 'string' && path.endsWith('/happier-jobs.slice/memory.high')) return 'max';
    if (typeof path === 'string' && path.endsWith('/happier-jobs.slice/memory.max')) return 'max';
    return read(path, ...args);
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const { root } = await fixture(t, { readMemory: admissionMemory.readLinuxAdmissionMemory });
  const healthy = await (await acquire(root, 20 * gib, t)).admit();
  await healthy.release();

  swapFree = 0;
  swapCached = gib;
  const healthyWithSwap = await (await acquire(root, 20 * gib, t, { noWait: true })).admit();
  await healthyWithSwap.release();
  await requestAdmissionSample(root);
  const beforeRead = meminfoReads;
  const sample = await requestAdmissionSample(root);
  assert.equal(sample.hostAvailableMemoryKiB, 30 * gib);
  assert.equal(sample.unreservedMemoryKiB, 30 * gib - emergencyKiB);
  assert.equal(sample.shmemKiB, 35 * gib);
  assert.equal(sample.swapUsedKiB, 12 * gib);
  assert.equal(meminfoReads, beforeRead, 'publishing status reuses the broker observation');

});

test('the idle broker watch raises and clears a RAM-disk advisory through the Board writer', linux, async t => {
  const clock = captureRecoveryClock(t);
  const gib = 1024 ** 3;
  const capacityKiB = 100 * gib / 1024;
  let free = 40 * gib / 4096;
  let mountReads = 0;
  let memoryReads = 0;
  const statfs = fs.statfsSync;
  t.mock.method(fs, 'statfsSync', (path, ...args) => {
    if (path !== '/dev/shm') return statfs(path, ...args);
    mountReads += 1;
    return { type: 0x01021994, bsize: 4096, blocks: 100 * gib / 4096, bfree: free };
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const { root, broker } = await fixture(t, { readMemory: () => {
    memoryReads += 1;
    return { availableMemoryKiB: 100, totalMemoryKiB: 100 };
  } });
  const board = join(root, 'BOARD.md');
  const notice = join(root, 'notice.md');
  await writeFile(board, '# Fixture board\n');
  const startSentinel = () => createLoadSentinel({ repoDir: root, graphs: [], signal: t.signal,
    post: async entry => {
      await writeFile(notice, entry);
      await postBoardEntry(board, notice);
    } });
  let sentinel = startSentinel();
  const controller = new AbortController();
  t.after(() => controller.abort());
  const watch = watchAdmissionSamples(root, { signal: controller.signal });
  const next = async () => ({ ...(await watch.next()).value, target: '@local' });
  const initial = await next();
  assert.deepEqual(initial.ramDisk, {
    capacityKiB, usedKiB: 60 * gib / 1024, overWarningThreshold: false,
  });
  await sentinel.sampleAdmissions(initial);
  assert.equal(clock.active.size, 1, 'a watcher reuses one existing resource catch-up');
  const before = { mountReads, memoryReads };
  free -= 1;
  await clock.tick();
  assert.equal(mountReads - before.mountReads, 1);
  assert.equal(memoryReads, before.memoryReads, 'idle advisory checks leave the admission sample alone');
  const raised = await next();
  assert.equal(raised.ramDisk.overWarningThreshold, true);
  await sentinel.sampleAdmissions(raised);

  const slot = await (await acquire(root, 1, t)).admit();
  assert.equal(broker.status().activeCount, 1, 'the advisory leaves admission capacity available');
  const samePressure = await next();
  await sentinel.sampleAdmissions(samePressure);
  sentinel = startSentinel();
  await sentinel.sampleAdmissions(samePressure);
  free += 1;
  await clock.tick();
  const cleared = await next();
  assert.equal(cleared.ramDisk.overWarningThreshold, false);
  await sentinel.sampleAdmissions(cleared);
  await sentinel.sampleAdmissions({ ...cleared });
  const headings = (await readFile(board, 'utf8')).split('\n').filter(line => line.startsWith('### '));
  assert.equal(headings.length, 2);
  assert.match(headings[0], /RAM disk advisory cleared/);
  assert.match(headings[1], /RAM disk advisory raised/);
  await slot.release();
  controller.abort();
  await watch.return();
});

test('external memory recovery refreshes between offers without new admission events', linux, async t => {
  const clock = captureRecoveryClock(t);
  let availableMemoryKiB = 10;
  const { root, broker } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB, totalMemoryKiB: 100 }),
  });
  const clients = await Promise.all([50, 30, 20].map(floor => acquire(root, floor, t)));
  const barrier = await request(root, { kind: 'sample' });
  await barrier.next();
  barrier.socket.destroy();
  assert.equal(broker.status().waitingCount, clients.length);
  const scheduledCatchUps = clock.active.size;
  const samples = broker.status().sampleCount;
  await clock.tick();
  const pressureTickSamples = broker.status().sampleCount - samples;
  assert.equal(broker.status().activeCount, 0);

  // Only the OS-memory fact changes. Status/check reads must neither refresh
  // it nor trigger admission; no new acquire/release/workspace event follows.
  availableMemoryKiB = 100;
  const beforeRead = broker.status().sampleCount;
  for (const message of [{ kind: 'sample' }, { kind: 'check', floorKiB: 50 }]) {
    const status = await request(root, message);
    await status.next();
    status.socket.destroy();
  }
  assert.equal(broker.status().sampleCount, beforeRead, 'status/check reads remain read-only');
  assert.equal(broker.status().activeCount, 0, 'readers cannot perform recovery admission');
  await clock.tick();
  assert.equal(broker.status().activeCount, clients.length,
    'RAM recovery must offer existing unlocked waiters without a new acquire or release');
  assert.equal(broker.status().waitingCount, 0);
  assert.equal(scheduledCatchUps, 1, 'all capacity waiters share the existing broker recovery clock');
  assert.equal(pressureTickSamples, 1, 'continued pressure samples once per tick, not per waiter');
  assert.equal(broker.status().sampleCount, beforeRead + clients.length, 'each fitting offer uses a fresh observation');
  const held = await Promise.all(clients.map(client => client.admit()));
  const admittedSamples = broker.status().sampleCount;
  assert.equal(clock.active.size, 0, 'admitted work without waiters has no recovery clock');
  await clock.tick();
  assert.equal(broker.status().sampleCount, admittedSamples, 'admitted work is not re-admitted per step');
  await Promise.all(held.map(value => value.release()));
});

test('memory recovery does not reoffer unchanged workspace demand or duplicate capacity observations', linux, async t => {
  const clock = captureRecoveryClock(t);
  let availableMemoryKiB = 100;
  const { root, broker } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB, totalMemoryKiB: 100 }),
  });
  const locks = [{ path: join(root, 'publication.lock') }];
  const priority = createWorkspaceBundleLockPriorityScope({ resources: locks });
  priority.activate();
  t.after(() => priority.dispose());
  const blocked = await acquire(root, 10, t, { locks });
  assert.equal((await blocked.next()).kind, 'reserved');
  assert.equal((await tryWorkspaceBuildResources({ locks })).acquired, false);
  blocked.socket.write(JSON.stringify({ kind: 'resources-busy' }) + '\n');
  const barrier = await request(root, { kind: 'sample' });
  await barrier.next();
  barrier.socket.destroy();
  availableMemoryKiB = 20;
  const memoryWaiter = await acquire(root, 50, t);
  const queued = await request(root, { kind: 'sample' });
  await queued.next();
  queued.socket.destroy();
  const samples = broker.status().sampleCount;
  availableMemoryKiB = 100;
  await clock.tick();
  assert.equal(broker.status().activeCount, 1, 'only the memory waiter receives an offer');
  assert.equal(broker.status().waitingCount, 1, 'unchanged publication demand remains blocked');
  assert.equal(broker.status().sampleCount, samples + 1, 'mixed resource and memory waits share one observation');
  const held = await memoryWaiter.admit();
  assert.equal(clock.active.size, 1, 'the same clock remains for publication liveness');
  const settledSamples = broker.status().sampleCount;
  await clock.tick();
  assert.equal(broker.status().sampleCount, settledSamples, 'unchanged workspace-only catch-up does not resample memory');
  await held.release();
});


test('slow recovery observations coalesce clock ticks, let status settle, and rearm for current waiters only', linux, async t => {
  const clock = captureRecoveryClock(t);
  const memory = { availableMemoryKiB: 10, totalMemoryKiB: 100 };
  let hold = false;
  let reads = 0;
  let started;
  let resolveStarted;
  const held = [];
  const { root, broker } = await fixture(t, { readMemory: () => {
    reads += 1;
    if (!hold) return memory;
    return new Promise(resolve => { held.push(resolve); resolveStarted(); });
  } });
  const client = await acquire(root, 50, t);
  const barrier = await request(root, { kind: 'sample' });
  await barrier.next();
  barrier.socket.destroy();
  const before = broker.status().sampleCount;
  const beforeReads = reads;
  hold = true;
  started = new Promise(resolve => { resolveStarted = resolve; });
  assert.equal(clock.active.size, 1, 'memory demand has a scheduled recovery');
  const firstTick = clock.tick();
  await Promise.race([started, firstTick]);
  assert.equal(reads, beforeReads + 1, 'the recovery tick reaches its OS observation');
  const extraTicks = [clock.tick(), clock.tick(), clock.tick()];
  const status = await request(root, { kind: 'sample' });
  try {
    held[0](memory);
    await firstTick;
    assert.equal(reads, beforeReads + 1, 'elapsed recovery ticks must not queue more OS observations');
    await Promise.all(extraTicks);
    const response = await status.next();
    assert.equal(response.sampleCount, before + 1, 'status settles after the one in-flight sample');
    assert.equal(clock.active.size, 1, 'a remaining memory waiter rearms one catch-up after completion');

    // Withdraw the waiter during the next held recovery, then introduce a new
    // waiter before that recovery completes. The expired handle cannot create
    // another timer while queued/running or cancel the replacement demand.
    started = new Promise(resolve => { resolveStarted = resolve; });
    const nextReads = reads;
    const nextTick = clock.tick();
    extraTicks.push(nextTick);
    await Promise.race([started, nextTick]);
    assert.equal(reads, nextReads + 1, 'the rearmed tick reaches its OS observation');
    client.socket.destroy();
    const replacement = await acquire(root, 50, t);
    hold = false;
    for (const resolve of held) resolve(memory);
    await nextTick;
    const settled = await request(root, { kind: 'sample' });
    await settled.next();
    settled.socket.destroy();
    assert.equal(broker.status().waitingCount, 1);
    assert.equal(clock.active.size, 1, 'withdrawal and replacement leave only the current catch-up');
    memory.availableMemoryKiB = 100;
    await clock.tick();
    const admitted = await replacement.admit();
    assert.equal(clock.active.size, 0, 'admission cancels catch-up when demand is gone');
    await admitted.release();
  } finally {
    hold = false;
    for (const resolve of held) resolve(memory);
    await Promise.allSettled([firstTick, ...extraTicks]);
    status.socket.destroy();
  }
});

test('an admitted slot without a scope sample keeps its bound until measured, even before p99', linux, async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  let workingSetKiB = null;
  let availableMemoryKiB = 100;
  const holderPid = 23000;
  const { root } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB, totalMemoryKiB: 100 }),
    readSlotWorkingSetKiB: pid => pid === holderPid ? workingSetKiB : null,
  });
  const holder = await (await acquire(root, 60, t, { pid: holderPid,
    className: 'compilation', durationClass: 'targeted-validation', p99DurationMs: 1000,
  })).admit();
  availableMemoryKiB = 88;
  now += 100;
  const unmeasurable = await acquire(root, 80, t, { noWait: true });
  assert.equal((await unmeasurable.next()).reason, 'HSTACK_MEMORY_BUSY', 'retain the floor until the launcher signals payload start');
  assert.equal((await requestAdmissionSample(root)).reservedMemoryKiB, 60);
  workingSetKiB = 12;
  await holder.report({ kind: 'slot-started' });
  const small = await acquire(root, 40, t, { noWait: true });
  const newJob = await small.admit();
  const charged = await requestAdmissionSample(root);
  assert.equal(charged.activeCount, 2, 'the next job fits beside the admitted holder');
  assert.equal(charged.reservedMemoryKiB, 100);
  assert.deepEqual(charged.overruns, [], 'memory accounting can use the live scope before an overrun is proven');
  await newJob.release();
  await holder.release();
});

test('an aged source bundle keeps its achievable memory pledge while overrun slots drain', { ...linux, timeout: 6000 }, async t => {
  const gib = 1024 * 1024;
  const floorKiB = 15.5 * gib;
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const processes = new Map();
  const { root } = await fixture(t, {
    readProcesses: () => processes,
    readMemory: () => ({
      availableMemoryKiB: 36 * gib - [...processes.values()].reduce((sum, proc) => sum + proc.pssKiB, 0),
      totalMemoryKiB: 64 * gib,
    }),
    admitDisk: () => ({ admitted: true }),
  });
  const slots = [];
  for (const [index, [grantGiB, residentGiB]] of [[10, 5], [10, 5], [2, 2], [1, 1]].entries()) {
    const pid = 902001 + index;
    const slot = await (await acquire(root, grantGiB * gib, t, {
      pid, className: 'validation', durationClass: 'validation', p99DurationMs: 1000,
    })).start();
    processes.set(pid, { pid, parentPid: 1, pssKiB: residentGiB * gib });
    slots.push({ pid, slot });
  }
  const head = await acquire(root, floorKiB, t, {
    className: 'source-bundle', entry: 'node apps/stack/scripts/build/build_source_runtime.mjs', arrivedAt: now,
  });
  const young = await requestAdmissionSample(root);
  assert.equal(young.availableMemoryKiB, 23 * gib);
  assert.equal(young.reservedMemoryKiB, 23 * gib);
  assert.equal(young.achievableMemoryKiB, 36 * gib);
  assert.equal(young.head?.reservationKiB, floorKiB);

  const assertSmallWaits = async () => {
    for (const className of ['validation', 'focused-validation', 'package-dist']) {
      const small = await acquire(root, gib, t, { className, noWait: true });
      assert.equal((await small.next()).reason, 'HSTACK_MEMORY_BUSY', `${className} must wait for the aged source bundle`);
    }
  };
  now += headReservationDelayMs;
  await assertSmallWaits();
  assert.equal((await requestAdmissionSample(root)).head?.reservationKiB, floorKiB);

  const releaseNext = async () => {
    const { pid, slot } = slots.pop();
    processes.delete(pid);
    await slot.release();
  };
  await releaseNext();
  await assertSmallWaits();
  assert.equal((await requestAdmissionSample(root)).activeCount, 3, 'a partial release must accumulate for the head');
  await releaseNext();
  const source = await head.admit();
  assert.equal(source.admitted.floorKiB, floorKiB);
  assert.equal((await requestAdmissionSample(root)).activeCount, 3, 'the source bundle starts beside the two long holders');
});

test('a parked focused offer wakes when the first matching peak fits, without waking an unrelated wrapper', linux, async t => {
  const gib = 1024 * 1024;
  let availableMemoryKiB = 10 * gib;
  let peakKiB = 9 * gib;
  const { root } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB, totalMemoryKiB: 16 * gib }),
    readSlotMemoryPeakBytes: () => peakKiB * 1024,
  });
  const identity = { className: 'validation', resourceClass: 'focused-validation-cli', component: 'apps/cli', entry: 'vitest', projects: ['.'] };
  const wrapper = await (await acquire(root, 9 * gib, t, { ...identity, entry: 'wrapper' })).admit();
  await wrapper.report({ kind: 'slot-completed', status: 0 });
  await wrapper.release();
  while ((await requestAdmissionSample(root)).activeCount) t.signal.throwIfAborted();
  peakKiB = 3 * gib;
  const active = await (await acquire(root, 6 * gib, t, identity)).admit();
  availableMemoryKiB = 6 * gib;
  const watch = await request(root, { kind: 'watch', capacity: true });
  t.after(() => watch.socket.destroy());
  const { capacityWatchId } = await watch.next();
  const offer = entry => acquire(root, 9 * gib, t, {
    ...identity, entry, noWait: true, capacityWatchId, capacityOfferId: entry,
  });
  for (const entry of ['vitest', 'wrapper']) {
    assert.equal((await (await offer(entry)).next()).capacityWatchArmed, true);
  }
  await active.report({ kind: 'slot-completed', status: 0 });
  await active.release();
  while ((await requestAdmissionSample(root)).activeCount) t.signal.throwIfAborted();
  watch.socket.write(JSON.stringify({ kind: 'sample' }) + '\n');
  assert.deepEqual((await watch.next()).capacityOfferIds, ['vitest']);
  const granted = await (await acquire(root, 9 * gib, t, identity)).admit();
  assert.equal(granted.reserved.floorKiB, 3 * gib);
  await granted.release();
});

test('an already queued compilation uses its class history as soon as the first related sample arrives', linux, async t => {
  const gib = 1024 * 1024;
  let availableMemoryKiB = 42 * gib;
  const { root } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB, totalMemoryKiB: 64 * gib }),
    admitDisk: () => ({ admitted: true }),
  });
  const activeIdentity = { className: 'compilation', component: 'apps/cli', entry: 'yarn typecheck', projects: ['apps/cli'] };
  const active = await (await acquire(root, 38 * gib, t, activeIdentity)).admit();
  const waiting = await acquire(root, 38 * gib, t, { className: 'compilation',
    component: 'apps/stack', entry: 'yarn compile', projects: ['apps/stack'] });
  const before = await requestAdmissionSample(root);
  assert.equal(before.head.minimumFloorKiB, 38 * gib);
  availableMemoryKiB = 16 * gib;
  await active.report({ kind: 'slot-working-set', ...activeIdentity, peakKiB: 4.25 * gib });
  await active.release();
  let after;
  do { after = await requestAdmissionSample(root); } while (after.sampleCount === before.sampleCount);
  assert.equal(after.waitingCount, 0);
  const admitted = await waiting.admit();
  assert.equal(admitted.reserved.floorKiB, 4.5 * gib);
  await admitted.release();
});

test('a retained compilation acquire uses the current cold floor', linux, async t => {
  const gib = 1024 * 1024;
  const { root } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB: 20 * gib, totalMemoryKiB: 64 * gib }),
    admitDisk: () => ({ admitted: true }),
  });
  const retained = await acquire(root, 38 * gib, t, {
    arrivedAt: Date.now() - headReservationDelayMs,
    className: 'compilation', resourceClass: 'compilation',
  });
  const sampled = await requestAdmissionSample(root);
  assert.equal(sampled.activeCount, 1, 'the reconnecting waiter fits the successor’s available memory');
  const granted = await retained.admit();
  assert.equal(granted.reserved.floorKiB, 17 * gib);
  await granted.release();
});

test('a waiting commit entry load keeps two CPU cores for the next gate grant', linux, async t => {
  const { root } = await fixture(t, { cpuCores: 6 });
  const cpu = await observedCpuRequests(root, [1, 2, 3]);
  const first = await (await acquire(root, 1, t, cpu.get(3))).admit();
  const second = await (await acquire(root, 1, t, cpu.get(2))).admit();
  const gate = await acquire(root, 1, t, { resourceClass: 'gate-entry-loads',
    cpuCost: HEAVYWEIGHT_COMMAND_RESOURCES['gate-entry-loads'].cpuCores });
  await requestAdmissionSample(root);
  const ordinary = await acquire(root, 1, t, { ...cpu.get(1), noWait: true });
  const response = await ordinary.next();
  assert.equal(response.reason, 'HSTACK_CPU_BUSY');
  await first.release();
  const granted = await gate.admit();
  const small = await (await acquire(root, 1, t, cpu.get(1))).admit();
  await small.release();
  await granted.release();
  await second.release();
});

test('one gate entry head reserves the next release before it becomes overdue', { ...linux, timeout: 6000 }, async t => {
  const { root } = await fixture(t, { cpuCores: 6, admitDisk: () => ({ admitted: true }) });
  const gateClass = { resourceClass: 'gate-entry-loads',
    cpuCost: HEAVYWEIGHT_COMMAND_RESOURCES['gate-entry-loads'].cpuCores };
  const runningGate = await (await acquire(root, 50, t, gateClass)).admit();
  const remainingGate = await (await acquire(root, 20, t, gateClass)).admit();
  const first = await acquire(root, 80, t, gateClass);
  const second = await acquire(root, 40, t, gateClass);
  const validation = await acquire(root, 20, t, { className: 'validation' });

  const queued = await requestAdmissionSample(root);
  assert.equal(queued.head?.minimumFloorKiB, 80, 'the first gate owns the next release while another gate runs');
  assert.equal(queued.waitingCount, 3, 'a newer validation cannot take the reserved 30 KiB');

  await runningGate.release();
  const granted = await first.admit();
  assert.equal((await requestAdmissionSample(root)).waitingCount, 2, 'the gate head receives the release while another gate still holds a slot');
  await granted.release();
  await remainingGate.release();
  const next = await second.admit();
  const validated = await validation.admit();
  await validated.release();
  await next.release();
});

test('commit entry uses its two charged cores under outside CPU pressure', linux, async t => {
  const { root } = await fixture(t, { cpuCores: 6, readCpuPressure: () => 6 });
  const gate = await acquire(root, 1, t, { resourceClass: 'gate-entry-loads',
    cpuCost: HEAVYWEIGHT_COMMAND_RESOURCES['gate-entry-loads'].cpuCores });
  const granted = await gate.admit();
  assert.equal(granted.admitted.cpuCores, 2);
  await granted.release();
});

test('commit entry loads use idle broker capacity beyond their two-core share', linux, async t => {
  const { root } = await fixture(t, { cpuCores: 6 });
  const gateClass = { resourceClass: 'gate-entry-loads',
    cpuCost: HEAVYWEIGHT_COMMAND_RESOURCES['gate-entry-loads'].cpuCores };
  const first = await (await acquire(root, 1, t, gateClass)).admit();
  const second = await (await acquire(root, 1, t, { ...gateClass, noWait: true })).admit();
  const check = await requestAdmissionSample(root, { kind: 'check', className: 'gate-entry-loads',
    floorKiB: 1, cpuCost: gateClass.cpuCost });
  assert.equal(check.kind, 'admitted');
  const third = await (await acquire(root, 1, t, { ...gateClass, noWait: true })).admit();
  assert.equal((await requestAdmissionSample(root)).reservedCpuCores, 6);
  for (const gate of [first, second, third]) await gate.release();
});

test('a waiting source bundle limits commit entry loads to their two-core share', { ...linux, timeout: 10000 }, async t => {
  const gib = 1024 * 1024;
  const { root } = await fixture(t, { cpuCores: 8,
    readMemory: () => ({ availableMemoryKiB: 32 * gib, totalMemoryKiB: 32 * gib }),
    admitDisk: () => ({ admitted: true }),
  });
  const entry = 'node apps/stack/scripts/build/build_source_runtime.mjs';
  const sourceCpuHistory = JSON.stringify(['cpu-millicores/source-bundle', '.', entry, []]);
  const cpu = await observedCpuRequests(root, [3], { [sourceCpuHistory]: [2500] });
  const holder = await (await acquire(root, gib, t, cpu.get(3))).admit();
  const gateClass = { resourceClass: 'gate-entry-loads',
    cpuCost: HEAVYWEIGHT_COMMAND_RESOURCES['gate-entry-loads'].cpuCores };
  const gate = await (await acquire(root, 3 * gib, t, gateClass)).admit();
  const source = await acquire(root, 13 * gib, t, {
    className: 'source-bundle', resourceClass: 'source-bundle',
    component: '.', entry,
    cpuCost: HEAVYWEIGHT_COMMAND_RESOURCES['source-bundle'].cpuCores,
  });
  let sample = await requestAdmissionSample(root);
  for (let attempt = 0; !sample.waitingCount && attempt < 20; attempt++) sample = await requestAdmissionSample(root);
  assert.equal(sample.waitingCount, 1);
  assert.equal(sample.unreservedCpuCores, 3, 'a second gate fits in the idle CPU while the source head waits');
  assert.ok(sample.unreservedMemoryKiB >= 3 * gib);
  const check = await requestAdmissionSample(root, { kind: 'check', className: 'gate-entry-loads',
    floorKiB: 3 * gib, cpuCost: gateClass.cpuCost });
  assert.equal(check.kind, 'refused');
  const excess = await acquire(root, 3 * gib, t, { ...gateClass, noWait: true });
  assert.equal((await excess.next()).kind, 'refused');
  const waitingGate = await acquire(root, 3 * gib, t, gateClass);
  const audited = await requestAdmissionSample(root, { kind: 'sample', includeQueue: true });
  assert.deepEqual(audited.queue.waiting.map(row => row.waitCheck), ['cpu', 'extra-gate']);

  await holder.release();
  const producer = await source.admit();
  assert.equal(producer.admitted.floorKiB, 13 * gib);
  assert.equal(producer.admitted.cpuCores, 4);
  await producer.release();
  await gate.release();
  await (await waitingGate.admit()).release();
});

test('normalizes ephemeral /tmp and .project/tmp paths in broker identityKey so learned peaks are reused across ephemeral runs', linux, async t => {
  const gib = 1024 * 1024;
  const { root, broker } = await fixture(t, { cpuCores: 128, readCpuPressure: () => 0,
    readMemory: () => ({ availableMemoryKiB: 100 * gib, totalMemoryKiB: 100 * gib }) });
  const runA = {
    className: 'package-dist',
    component: '../../../../../tmp/w78-ephemeral-aaaaaa/packages/agents',
    entry: 'node /tmp/w78-ephemeral-aaaaaa/scripts/workspaces/ensureWorkspacePackagesBuilt.mjs',
    projects: ['.project/tmp/LANE-A-1210/tsconfig.focused.json'],
  };
  const runB = {
    className: 'package-dist',
    component: '../../../../../tmp/w78-ephemeral-bbbbbb/packages/agents',
    entry: 'node /tmp/w78-ephemeral-bbbbbb/scripts/workspaces/ensureWorkspacePackagesBuilt.mjs',
    projects: ['.project/tmp/LANE-B-1210/tsconfig.focused.json'],
  };
  const first = await runAdmittedTask({ root, ...runA, floorKiB: 6 * gib,
    readJobPeakKiB: () => Math.round(3.25 * gib), repoDir: root, cacheBaseDir: root, env: {} }, () => 0);
  assert.equal(first, 0);
  await requestAdmissionSample(root);
  const secondFloor = broker.recordedIdentityFloorKiB({ ...runB, resourceClass: runB.className, floorKiB: 6 * gib });
  assert.equal(secondFloor, 3.5 * gib, 'ephemeral /tmp and .project/tmp paths must reuse the learned working-set floor');
  const second = await runAdmittedTask({ root, ...runB, floorKiB: 6 * gib,
    readJobPeakKiB: () => Math.round(3.25 * gib), repoDir: root, cacheBaseDir: root, env: {} }, () => 0);
  assert.equal(second, 0);
  await requestAdmissionSample(root);
  const recorded = JSON.parse(await readFile(join(root, 'identity-kernel-peaks.json'), 'utf8'));
  const memoryKeys = Object.keys(recorded).filter(k => k.startsWith('["package-dist",'));
  assert.equal(memoryKeys.length, 1, 'expected one normalized memory key, got: ' + JSON.stringify(memoryKeys));
  assert.doesNotMatch(memoryKeys[0], /w78-ephemeral-|LANE-A-1210|LANE-B-1210/);
});

test('cold placement probes reuse decoded history and preserve family sizing', linux, async t => {
  const gib = 1024 * 1024;
  const { root } = await fixture(t);
  const entry = 'node history-probe.mjs';
  const family = JSON.stringify(['validation', 'apps/cli', entry, ['apps/cli']]);
  const other = JSON.stringify(['package-dist', '.', 'node unrelated.mjs', ['.']]);
  await writeFile(join(root, 'identity-kernel-peaks.json'), JSON.stringify({ [family]: [4 * gib], [other]: [8 * gib] }));
  const parse = JSON.parse;
  let historyDecodes = 0;
  t.mock.method(JSON, 'parse', (value, ...args) => {
    if (value === family || value === other) historyDecodes++;
    return parse(value, ...args);
  });
  const probe = component => requestAdmissionSample(root, {
    kind: 'sample',
    identity: { resourceClass: 'validation', component, entry, projects: ['apps/cli/source'], floorKiB: gib },
  });
  assert.equal((await probe('apps/cli/one')).identityFloorKiB, 4 * gib);
  const initialDecodes = historyDecodes;
  assert.ok(initialDecodes > 0);
  assert.equal((await probe('apps/cli/two')).identityFloorKiB, 4 * gib);
  assert.equal((await probe('apps/cli/three')).identityFloorKiB, 4 * gib);
  assert.equal(historyDecodes, initialDecodes, 'cold identities must not decode the history again');
});

test('collapses historical /tmp and .project/tmp keys when reading identity-kernel-peaks.json without evicting unrelated repo keys', linux, async t => {
  const gib = 1024 * 1024;
  const { root, broker } = await fixture(t, { cpuCores: 128, readCpuPressure: () => 0,
    readMemory: () => ({ availableMemoryKiB: 100 * gib, totalMemoryKiB: 100 * gib }) });
  const keepKeyA = JSON.stringify(['validation', 'apps/cli', 'pnpm run test', ['apps/cli']]);
  const keepKeyB = JSON.stringify(['package-dist', 'packages/protocol', 'node scripts/workspaces/ensureWorkspacePackagesBuilt.mjs', ['packages/protocol']]);
  const history = {
    [keepKeyA]: [4 * gib],
    [keepKeyB]: [5 * gib],
    [JSON.stringify(['validation', '.', 'node /tmp/P03-QUEUE-WASTE.aaa111/replica-import.mjs', ['.']])]: [2.25 * gib],
    [JSON.stringify(['validation', '.', 'node /tmp/P03-QUEUE-WASTE.bbb222/replica-import.mjs', ['.']])]: [2.25 * gib],
    [JSON.stringify(['validation', '.', 'bash .project/tmp/TRIAGE-1/run.sh', ['.']])]: [1.25 * gib],
    [JSON.stringify(['validation', '.', 'bash /home/dev/0.3/.project/tmp/TRIAGE-2/other.sh', ['.']])]: [1.25 * gib],
  };
  await writeFile(join(root, 'identity-kernel-peaks.json'), JSON.stringify(history));
  const reusedTmp = broker.recordedIdentityFloorKiB({
    className: 'validation', resourceClass: 'validation', component: '.',
    entry: 'node /tmp/P03-QUEUE-WASTE.zzz999/replica-import.mjs', projects: ['.'], floorKiB: 8 * gib,
  });
  assert.equal(reusedTmp, 2.5 * gib, 'new /tmp temp dir must reuse normalized historical peak');
  const reusedProjTmp = broker.recordedIdentityFloorKiB({
    className: 'validation', resourceClass: 'validation', component: '.',
    entry: 'bash .project/tmp/TRIAGE-9/third.sh', projects: ['.'], floorKiB: 8 * gib,
  });
  assert.equal(reusedProjTmp, 1.5 * gib, 'new .project/tmp path must reuse normalized historical peak');
  assert.equal(broker.recordedIdentityFloorKiB({
    className: 'validation', resourceClass: 'validation', component: 'apps/cli',
    entry: 'pnpm run test', projects: ['apps/cli'], floorKiB: 8 * gib,
  }), 4 * gib);
  assert.equal(broker.recordedIdentityFloorKiB({
    className: 'package-dist', resourceClass: 'package-dist', component: 'packages/protocol',
    entry: 'node scripts/workspaces/ensureWorkspacePackagesBuilt.mjs', projects: ['packages/protocol'], floorKiB: 8 * gib,
  }), 5 * gib);
});

test('a waiting head whose floor fits real available memory holds smaller admissions until the head is granted', { ...linux, timeout: 10_000 }, async t => {
  const gib = 1024 * 1024;
  const { root } = await fixture(t, {
    cpuCores: 128,
    readCpuPressure: () => 0,
    readMemory: () => ({ availableMemoryKiB: 47 * gib, totalMemoryKiB: 125 * gib }),
    admitDisk: () => ({ admitted: true }),
  });
  const active = [];
  for (let index = 0; index < 15; index += 1) {
    active.push(await (await acquire(root, 2 * gib, t, { className: 'validation' })).admit());
  }
  const largeHead = await acquire(root, Math.round(19.5 * gib), t, { className: 'validation' });
  const waitingSample = await requestAdmissionSample(root);
  assert.equal(waitingSample.activeCount, 15);
  assert.equal(waitingSample.waitingCount, 1);
  assert.equal(waitingSample.head?.minimumFloorKiB, Math.round(19.5 * gib));
  assert.equal(waitingSample.unreservedMemoryKiB, 0, 'waiting head must hold unreserved memory against new admissions');

  for (const className of ['validation', 'focused-validation', 'package-dist']) {
    const probe = await requestAdmissionSample(root, { kind: 'check', className, floorKiB: 2 * gib, cpuCost: 1 });
    assert.equal(probe.kind, 'refused', `check probe for ${className} must be refused while head waits`);
    assert.equal(probe.reason, 'HSTACK_MEMORY_BUSY');
    const noWaitSmall = await acquire(root, 2 * gib, t, { className, noWait: true });
    assert.equal((await noWaitSmall.next()).reason, 'HSTACK_MEMORY_BUSY',
      `noWait ${className} must not slip past waiting head`);
  }

  const queuedSmall = [
    await acquire(root, 2 * gib, t, { className: 'validation' }),
    await acquire(root, 2 * gib, t, { className: 'focused-validation' }),
    await acquire(root, 2 * gib, t, { className: 'package-dist' }),
  ];
  const heldSample = await requestAdmissionSample(root);
  assert.equal(heldSample.activeCount, 15, 'blocking smaller arrivals must hold while the head waits');
  assert.equal(heldSample.waitingCount, 4);

  // Trickle-release one active slot (19 GiB unreserved, still below 19.5 GiB):
  // repeated small arrivals still must not consume the freed memory.
  await active.pop().release();
  for (const className of ['validation', 'focused-validation', 'package-dist']) {
    const lateNoWait = await acquire(root, 2 * gib, t, { className, noWait: true });
    assert.equal((await lateNoWait.next()).reason, 'HSTACK_MEMORY_BUSY',
      `trickle-released slot must accumulate for the waiting head, not ${className}`);
  }
  const trickleSample = await requestAdmissionSample(root);
  assert.equal(trickleSample.activeCount, 14, 'queued small jobs must stay held after partial release');
  assert.equal(trickleSample.waitingCount, 4);

  // Releasing a second active slot frees 21 GiB >= 19.5 GiB: the head must be granted FIRST.
  await active.pop().release();
  const admittedHead = await largeHead.admit();
  assert.equal(admittedHead.admitted.floorKiB, Math.round(19.5 * gib));

  // Once the head is granted and enough memory is free, queued small jobs admit normally.
  for (let index = 0; index < 3; index += 1) await active.pop().release();
  for (const waiter of queuedSmall) await (await waiter.admit()).release();
  await admittedHead.release();
  for (const slot of active) await slot.release();
});

test('small jobs admit immediately when no head is waiting and after a waiting head withdraws', { ...linux, timeout: 10_000 }, async t => {
  const gib = 1024 * 1024;
  const { root } = await fixture(t, {
    cpuCores: 128,
    readCpuPressure: () => 0,
    readMemory: () => ({ availableMemoryKiB: 47 * gib, totalMemoryKiB: 125 * gib }),
    admitDisk: () => ({ admitted: true }),
  });
  const active = [];
  for (let index = 0; index < 15; index += 1) {
    active.push(await (await acquire(root, 2 * gib, t, { className: 'validation' })).admit());
  }
  const probeBefore = await requestAdmissionSample(root, { kind: 'check', className: 'validation', floorKiB: 2 * gib, cpuCost: 1 });
  assert.equal(probeBefore.kind, 'admitted');
  const smallNow = await (await acquire(root, 2 * gib, t, { className: 'validation', noWait: true })).admit();
  await smallNow.release();
  const focusedNow = await (await acquire(root, 2 * gib, t, { className: 'focused-validation' })).admit();
  await focusedNow.release();

  // Queue a fitting head, confirm hold, then withdraw it and verify small jobs resume immediately.
  const head = await acquire(root, Math.round(19.5 * gib), t, { className: 'source-bundle' });
  assert.equal((await requestAdmissionSample(root)).waitingCount, 1);
  const probeDuring = await requestAdmissionSample(root, { kind: 'check', className: 'validation', floorKiB: 2 * gib, cpuCost: 1 });
  assert.equal(probeDuring.kind, 'refused');
  head.socket.destroy();
  while ((await requestAdmissionSample(root)).waitingCount !== 0) await new Promise(resolve => setImmediate(resolve));
  const probeAfter = await requestAdmissionSample(root, { kind: 'check', className: 'validation', floorKiB: 2 * gib, cpuCost: 1 });
  assert.equal(probeAfter.kind, 'admitted');
  const smallAfter = await (await acquire(root, 2 * gib, t, { className: 'validation', noWait: true })).admit();
  await smallAfter.release();
  for (const slot of active) await slot.release();
});

test('an aged waiter whose floor exceeds achievable memory leaves capacity for small jobs', { ...linux, timeout: 10_000 }, async t => {
  const gib = 1024 * 1024;
  const { root } = await fixture(t, {
    cpuCores: 128,
    readCpuPressure: () => 0,
    readMemory: () => ({ availableMemoryKiB: 20 * gib, totalMemoryKiB: 125 * gib }),
    admitDisk: () => ({ admitted: true }),
  });
  const holder = await (await acquire(root, 5 * gib, t, { className: 'validation' })).admit();
  const unachievableHead = await acquire(root, 60 * gib, t, {
    className: 'validation', arrivedAt: Date.now() - headReservationDelayMs,
  });
  const initial = await requestAdmissionSample(root);
  assert.equal(initial.waitingCount, 1);
  assert.equal(initial.achievableMemoryKiB, 20 * gib);

  const probe = await requestAdmissionSample(root, { kind: 'check', className: 'validation', floorKiB: 2 * gib, cpuCost: 1 });
  assert.equal(probe.kind, 'admitted', 'unachievable head must not block read-only check probes');

  const admittedSmall = [];
  for (const [className, noWait] of [['validation', true], ['focused-validation', false], ['package-dist', false]]) {
    admittedSmall.push(await (await acquire(root, 2 * gib, t, { className, noWait })).admit());
  }
  const after = await requestAdmissionSample(root);
  assert.equal(after.activeCount, 4, 'fitting small jobs must still admit when waiting head exceeds real available memory');
  assert.equal(after.waitingCount, 1, 'unachievable head stays queued');

  unachievableHead.socket.destroy();
  for (const slot of admittedSmall) await slot.release();
  await holder.release();
});

test('an overdue head beyond achievable memory on an idle host does not hold smaller jobs (linux1 2026-12-14)', { ...linux, timeout: 10_000 }, async t => {
  // linux1 17:20 UTC: no admitted slot, 4.3 GiB achievable in the jobs slice
  // (QA stacks and browsers hold the rest), a 5 GiB compiler waiting 600 min,
  // and 0.5-3 GiB jobs that fit queued behind it for hours.
  const gib = 1024 * 1024;
  const achievableKiB = Math.round(4.3 * gib);
  const { root } = await fixture(t, {
    cpuCores: 8,
    readCpuPressure: () => 3,
    readMemory: () => ({ availableMemoryKiB: achievableKiB, totalMemoryKiB: 25 * gib }),
    admitDisk: () => ({ admitted: true }),
  });
  const unachievableHead = await acquire(root, 5 * gib, t, {
    className: 'validation', cpuCost: 2, arrivedAt: Date.now() - 2 * headReservationDelayMs,
  });
  const behind = await acquire(root, 2 * gib, t, {
    className: 'focused-validation', cpuCost: 1, arrivedAt: Date.now() - headReservationDelayMs,
  });
  const sample = await requestAdmissionSample(root);
  assert.equal(sample.achievableMemoryKiB, achievableKiB);
  assert.equal(sample.activeCount, 1, 'a fitting overdue job must start while the head cannot fit even an empty host');
  assert.equal(sample.waitingCount, 1, 'the unachievable head stays queued with its turn');
  await (await behind.admit()).release();
  unachievableHead.socket.destroy();
});

test('a retained compiler below live capacity leaves the 4.5 GiB QA start free and keeps its arrival', linux, async t => {
  const gib = 1024 * 1024;
  let resident = 18 * gib;
  const { root } = await fixture(t, {
    cpuCores: 48, readCpuPressure: () => 0,
    readMemory: () => ({ availableMemoryKiB: 64 * gib - resident, totalMemoryKiB: 64 * gib,
      hostAvailableMemoryKiB: 54 * gib - resident, hostTotalMemoryKiB: 128 * gib }),
    readSlotWorkingSetKiB: pid => pid === 20001 ? resident : null,
  });
  const running = await (await acquire(root, 18 * gib, t, { pid: 20001 })).start();
  const arrivedAt = Date.now() - headReservationDelayMs;
  const comparison = await acquire(root, 36 * gib, t, {
    className: 'compilation', resourceClass: 'gate-type-coherence', pid: 21000,
    autoHostMemoryFloorKiB: 61 * gib, arrivedAt,
  });
  const before = await requestAdmissionSample(root);
  assert.equal(before.hostAvailableMemoryKiB, 36 * gib);
  assert.equal(before.achievableHostAvailableMemoryKiB, 54 * gib);
  assert.equal(before.headWait.check, 'memory-budget');
  assert.equal(before.head, null, 'a retained compiler short of memory cannot reserve the worker');
  const start = { className: 'source-reload', floorKiB: 4.5 * gib, cpuCost: 2, autoHostMemoryFloorKiB: 25 * gib };
  assert.equal((await requestAdmissionSample(root, { kind: 'check', ...start })).kind, 'admitted');
  const qa = await (await acquire(root, start.floorKiB, t, { ...start, noWait: true })).admit();
  assert.equal(qa.admitted.floorKiB, start.floorKiB);
  const after = await requestAdmissionSample(root, { kind: 'sample', includeQueue: true });
  assert.deepEqual(after.queue.waiting.map(row => row.arrivedAt), [arrivedAt]);
  await qa.release();
  resident = 0;
  await running.release();
  const granted = await comparison.admit();
  assert.equal(granted.admitted.floorKiB, 36 * gib);
  await granted.release();
});

for (const [label, floorGiB, options] of [
  ['retained', 36, {}],
  ['measurement', 56, { compilerMemoryMeasurement: true }],
]) test(`a ${label} full comparison uses the current host reading above live emergency`, linux, async t => {
  const gib = 1024 * 1024;
  const clock = captureRecoveryClock(t);
  let holderResidentKiB = null;
  let free = (floorGiB + 28) * gib;
  const { root } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB: 96 * gib, totalMemoryKiB: 100 * gib,
      hostAvailableMemoryKiB: free, hostTotalMemoryKiB: 128 * gib }),
    readSlotWorkingSetKiB: pid => pid === 23000 ? holderResidentKiB : null,
  });
  const comparison = { className: 'compilation', resourceClass: 'gate-type-coherence',
    autoHostMemoryFloorKiB: 61 * gib };
  const running = await (await acquire(root, 36 * gib, t, { ...comparison, pid: 23000 })).start();
  // The comparison is still ramping toward its 36 GiB peak and owes 29 GiB.
  holderResidentKiB = 20 * gib;
  await clock.tick();
  assert.equal((await requestAdmissionSample(root)).creditedResidentMemoryKiB, 20 * gib);
  holderResidentKiB = 7 * gib;
  const next = () => acquire(root, floorGiB * gib, t, { ...comparison, ...options, pid: 23001,
    autoHostMemoryFloorKiB: (floorGiB + 25) * gib, noWait: true });
  free = emergencyKiB + (floorGiB + 29) * gib - 1;
  assert.equal((await (await next()).next()).reason, 'HSTACK_MEMORY_BUSY');
  free += 1;
  const granted = await (await next()).admit();
  await granted.release();
  await running.release();
});

test('an overdue coherence comparison yields while short of physical host memory', linux, async t => {
  const gib = 1024 * 1024;
  const now = Date.now();
  t.mock.method(Date, 'now', () => now);
  let holderResidentKiB = null;
  let free = 62 * gib;
  const { root } = await fixture(t, {
    readCpuPressure: () => 0,
    readMemory: () => ({ availableMemoryKiB: 77 * gib, totalMemoryKiB: 200 * gib,
      hostAvailableMemoryKiB: free, hostTotalMemoryKiB: 256 * gib }),
    readSlotWorkingSetKiB: pid => pid === 23000 ? holderResidentKiB : null,
  });
  const comparison = { className: 'compilation', resourceClass: 'gate-type-coherence',
    durationClass: 'compilation', p99DurationMs: 1_000, autoHostMemoryFloorKiB: 61 * gib };
  const holder = await (await acquire(root, 36 * gib, t, { ...comparison, pid: 23000 })).start();
  // The holder is still ramping toward its 36 GiB peak and owes 28 GiB.
  holderResidentKiB = 20 * gib;
  const earlier = await (await acquire(root, gib, t, { durationClass: 'validation', p99DurationMs: 200 })).admit();
  assert.equal(earlier.reserved.creditedResidentMemoryKiB, 20 * gib);
  holderResidentKiB = 8 * gib;
  free = (34 + 28) * gib;
  const head = await acquire(root, 36 * gib, t, { ...comparison, arrivedAt: now - headReservationDelayMs });
  const placement = await requestAdmissionSample(root, { kind: 'sample',
    identity: { resourceClass: 'validation', component: '.', entry: 'node probe.test.mjs', projects: ['.'], floorKiB: gib } });
  assert.equal(placement.head, null);
  assert.equal(placement.headWait.check, 'memory-budget');
  assert.equal(placement.headWait.requiredKiB, 36 * gib);
  assert.equal(placement.headWait.availableKiB, 33 * gib - emergencyKiB);
  assert.equal(placement.expectedStartMs, 0, 'the unrelated validation fits while the comparison waits');
  const follower = p99DurationMs => acquire(root, gib, t, { durationClass: 'validation', p99DurationMs, noWait: true });
  for (const durationMs of [1_001, 500]) {
    const slot = await (await follower(durationMs)).admit();
    assert.equal(slot.reserved.backfill, undefined);
    await slot.release();
  }
  free = 62 * gib;
  await earlier.release();
  await holder.release();
  await (await head.admit()).release();
});

test('AUTO placement charges each queued full comparison until its projected release', linux, async t => {
  const gib = 1024 * 1024;
  const now = Date.now();
  t.mock.method(Date, 'now', () => now);
  let hostAvailableMemoryKiB = 62 * gib;
  const { root } = await fixture(t, {
    cpuCores: 8, readCpuPressure: () => 0,
    readMemory: () => ({ availableMemoryKiB: 77 * gib, totalMemoryKiB: 200 * gib,
      hostAvailableMemoryKiB, hostTotalMemoryKiB: 256 * gib }),
    readSlotWorkingSetKiB: pid => pid === 23000 ? 8 * gib : null,
  });
  const comparison = { className: 'compilation', resourceClass: 'gate-type-coherence',
    durationClass: 'compilation', autoHostMemoryFloorKiB: 61 * gib, cpuCost: 3, queueFirst: true };
  const holder = await (await acquire(root, 18 * gib, t, {
    className: 'compilation', compilerMemoryMeasurement: true, cpuCost: 6,
    pid: 23000, durationClass: 'compilation', p99DurationMs: 1_000,
  })).start();
  await sampleHolderWorkingSet(root, t, 8 * gib);
  const first = await acquire(root, 36 * gib, t, { ...comparison, pid: 23001, p99DurationMs: 500 });
  const probe = () => requestAdmissionSample(root, { kind: 'sample',
    identity: { resourceClass: 'focused-validation', component: '.', entry: 'node probe.test.mjs', projects: ['.'], floorKiB: gib } });
  const firstPlacement = await probe();
  assert.equal(firstPlacement.headWait.check, 'cpu', 'the physically fitting first comparison waits for cores');
  assert.equal(firstPlacement.expectedStartMs, 1_000);
  const second = await acquire(root, 36 * gib, t, { ...comparison, pid: 23002, p99DurationMs: 2_000 });
  const placement = await probe();
  assert.equal(placement.waitingCount, 2);
  assert.equal(placement.expectedStartMs, 1_500,
    'after the holder exits the first comparison still leaves too little physical room for the second');
  hostAvailableMemoryKiB = 70 * gib;
  await holder.release();
  await (await first.admit()).release();
  await (await second.admit()).release();
});

for (const [tier, queueFirst, aged, availableGiB = 40] of [
  ['overdue ordinary', false, true], ['recent queue-first', true, false], ['recent ordinary', false, false],
]) test(`the ${tier} compiler leaves fitting work free to start while short of host memory`, { ...linux, timeout: 10_000 }, async t => {
  const gib = 1024 * 1024;
  const now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const pid = 23000;
  let residentKiB = 0;
  const { root } = await fixture(t, {
    cpuCores: 48, readCpuPressure: () => 0,
    readMemory: () => ({ availableMemoryKiB: availableGiB * gib - residentKiB, totalMemoryKiB: 64 * gib,
      hostAvailableMemoryKiB: 44 * gib - residentKiB, hostTotalMemoryKiB: 128 * gib }),
    readSlotWorkingSetKiB: candidate => candidate === pid ? residentKiB : null,
  });
  const duration = p99DurationMs => ({ durationClass: 'validation', p99DurationMs });
  const holder = await (await acquire(root, 18 * gib, t, { ...duration(1_000), cpuCost: 2, pid })).start();
  residentKiB = 18 * gib;
  await requestAdmissionSample(root);
  const head = await acquire(root, 17 * gib, t, { className: 'compilation', cpuCost: 2, compilerMemoryMeasurement: true,
    autoHostMemoryFloorKiB: 42 * gib, queueFirst, arrivedAt: aged ? now - headReservationDelayMs : now - 1 });
  const placement = await requestAdmissionSample(root, { kind: 'sample',
    identity: { resourceClass: 'validation', component: '.', entry: 'node probe.test.mjs', projects: ['.'], floorKiB: gib } });
  assert.equal(placement.expectedStartMs, 0, 'the validation placement is available before live memory recovers');
  assert.equal(placement.head, null);
  assert.equal(placement.headWait.check, 'memory-budget');
  for (const durationMs of [2_000, 500]) {
    const fitting = await (await acquire(root, gib, t, { ...duration(durationMs), cpuCost: 1, noWait: true })).admit();
    assert.equal(fitting.reserved.backfill, undefined);
    await fitting.release();
  }
  const tooBig = await acquire(root, (availableGiB - 18 + 1) * gib, t, { cpuCost: 1, noWait: true });
  assert.equal((await tooBig.next()).reason, 'HSTACK_MEMORY_BUSY', 'the live commitment still applies');
  residentKiB = 0;
  await holder.release();
  await (await head.admit()).release();
});

test('named compiler placement uses the same hard capacity as acquire and keeps a transient wait eligible', { ...linux, timeout: 10_000 }, async t => {
  const gib = 1024 * 1024;
  let hostTotalMemoryKiB = 20 * gib - 1;
  let availableKiB = 20 * gib;
  const { root } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB: availableKiB, totalMemoryKiB: 24 * gib,
      hostAvailableMemoryKiB: availableKiB, hostTotalMemoryKiB }),
  });
  const identity = { resourceClass: 'compilation', component: '.', entry: 'node compiler.mjs',
    projects: ['.'], floorKiB: 17 * gib };
  const input = reserveKiB => ({ ...identity, compilerBudget: { reserveKiB } });
  const sample = reserveKiB => samplePlacement(root, identity, { HAPPIER_ADMISSION_SAMPLE_HOST_RESERVE_KIB: String(reserveKiB) });
  const ask = (reserveKiB, options = {}) => acquire(root, identity.floorKiB, t,
    { ...input(reserveKiB), className: 'compilation', ...options });

  assert.equal((await (await ask(0)).next()).reason, 'HSTACK_MEMORY_CAPACITY');
  assert.equal((await sample(0)).identityMemoryCapacityFits, false, 'the cold compiler cannot fit above the emergency level');

  hostTotalMemoryKiB = 40 * gib;
  availableKiB = 30 * gib;
  const retained = await (await ask(25 * gib, { noWait: true })).admit();
  assert.equal((await sample(25 * gib)).identityMemoryCapacityFits, true, 'retired host reserves cannot make the job impossible');
  await retained.release();

  hostTotalMemoryKiB = 125 * gib;
  availableKiB = 10 * gib;
  const waiting = await ask(25 * gib);
  const placement = await sample(25 * gib);
  assert.equal(placement.waitingCount, 1);
  assert.equal(placement.identityMemoryCapacityFits, true, 'low available memory only delays the job');
  assert.equal(placement.identityFloorKiB, 17 * gib, 'the cold compiler books its class value, without headroom');

  availableKiB = 64 * gib;
  const grant = await waiting.admit();
  assert.equal(grant.reserved.floorKiB, placement.identityFloorKiB);
  await grant.release();
});

test('a managed compiler preserves concurrent launch commitments above the emergency level', linux, async t => {
  const gib = 1024 * 1024;
  const { root, broker } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB: 60 * gib, totalMemoryKiB: 100 * gib,
      hostAvailableMemoryKiB: 43 * gib, hostTotalMemoryKiB: 100 * gib }),
    readCpuPressure: () => 0,
  });
  const compiler = (pid, floorGiB) => acquire(root, floorGiB * gib, t, {
    className: 'compilation', pid, cpuCost: 1, noWait: true,
    compilerBudget: { reserveKiB: 25 * gib, scopeLimitKiB: floorGiB * gib },
  });
  const first = await (await compiler(23000, 18)).admit();
  const second = await (await compiler(23001, 15)).admit();
  assert.equal(broker.status().reservedMemoryKiB, 33 * gib);
  assert.equal((await (await compiler(23002, 11)).next()).reason, 'HSTACK_MEMORY_BUSY',
    '33 GiB outstanding plus 11 GiB cannot fit in 43 GiB');
  await second.release();
  await first.release();
});

async function sampleHolderWorkingSet(root, t, expectedKiB, holders = 1) {
  // A provisional offer takes a fresh sample without starting another payload.
  const observer = await acquire(root, 1, t, { pid: 999999, cpuCost: 1, noWait: true });
  const sample = await observer.next();
  assert.equal(sample.kind, 'reserved');
  assert.equal(sample.creditedResidentMemoryKiB, expectedKiB);
  observer.socket.end();
  await once(observer.socket, 'close');
  while ((await requestAdmissionSample(root)).activeCount > holders) {
    t.signal.throwIfAborted();
    await new Promise(setImmediate);
  }
}

for (const constraint of ['cold start', 'late peak']) test(`a managed compiler yields to fitting work until its ${constraint} fits`, { ...linux, timeout: 10_000 }, async t => {
  const gib = 1024 * 1024;
  const holderGiB = constraint === 'late peak' ? 36 : 18;
  let hostGiB = 80;
  let sliceGiB = 64;
  let residentGiB = 0;
  const { root, broker } = await fixture(t, {
    cpuCores: 5,
    readCpuPressure: () => 0,
    readMemory: () => ({
      availableMemoryKiB: (sliceGiB - residentGiB) * gib, totalMemoryKiB: 100 * gib,
      hostAvailableMemoryKiB: (hostGiB - residentGiB) * gib, hostTotalMemoryKiB: 125 * gib,
    }),
    readSlotWorkingSetKiB: pid => pid === 23000 && residentGiB > 0 ? residentGiB * gib : null,
  });
  const compiler = (pid, floorGiB) => acquire(root, floorGiB * gib, t, {
    className: 'compilation', resourceClass: pid === 23000 ? 'compilation' : 'compilation-cli',
    pid, cpuCost: 1, queueFirst: true, compilerBudget: { reserveKiB: 25 * gib, scopeLimitKiB: floorGiB * gib },
  });
  const holder = await (await compiler(23000, holderGiB)).start();
  // The holder has not reached its peak yet, so it still owes its growth.
  residentGiB = holderGiB - 1;
  await sampleHolderWorkingSet(root, t, (holderGiB - 1) * gib);
  residentGiB = 2;
  // Exactly 3 GiB remain above emergency.
  hostGiB = holderGiB + 3 + emergencyKiB / gib;
  const head = await compiler(23001, 15);
  const pending = await requestAdmissionSample(root);
  assert.equal(pending.waitingCount, 1);
  assert.equal(pending.head, null, 'a compiler short of memory must not pledge fitting capacity');
  const follower = await (await acquire(root, 3 * gib, t,
    { cpuCost: 1, pid: 23002, queueFirst: true, noWait: true })).admit();
  assert.equal(broker.status().reservedMemoryKiB, (holderGiB + 3) * gib);
  // Exactly the incoming commitment remains once the follower releases.
  hostGiB = holderGiB + 15 + emergencyKiB / gib;
  sliceGiB = holderGiB + 15;
  await follower.release();
  const recovered = await head.admit();
  assert.equal(broker.status().reservedMemoryKiB, (holderGiB + 15) * gib);
  await recovered.release();
  await holder.release();
});

// linux1 2026-12-23: an overdue waiter pledged the memory a queue-first CLI build
// was waiting for, so the build sat in later-turn behind every overdue waiter.
test('a queue-first compiler short of memory keeps its turn ahead of an overdue waiter', { ...linux, timeout: 10_000 }, async t => {
  const gib = 1024 * 1024;
  const { root } = await fixture(t, {
    readCpuPressure: () => 0,
    readMemory: () => ({ availableMemoryKiB: 64 * gib, totalMemoryKiB: 100 * gib,
      hostAvailableMemoryKiB: 80 * gib, hostTotalMemoryKiB: 125 * gib }),
  });
  const holder = await (await acquire(root, 40 * gib, t, { cpuCost: 1, pid: 23000 })).admit();
  const overdue = await acquire(root, 40 * gib, t, { cpuCost: 1, pid: 23001, arrivedAt: Date.now() - 30 * 60_000 });
  const compiler = await acquire(root, 30 * gib, t, {
    className: 'compilation', resourceClass: 'compilation-cli', pid: 23002, cpuCost: 1, queueFirst: true,
    compilerBudget: { reserveKiB: 25 * gib, scopeLimitKiB: 30 * gib },
  });
  const pending = await requestAdmissionSample(root, { kind: 'sample', includeQueue: true });
  assert.equal(pending.waitingCount, 2);
  assert.equal(pending.head, null, 'no later waiter may pledge the memory a queue-first compiler waits for');
  assert.notEqual(pending.queue.waiting.find(item => item.queueFirst)?.waitCheck, 'later-turn');
  await holder.release();
  await compiler.admit();
  const after = await requestAdmissionSample(root, { kind: 'sample', includeQueue: true });
  assert.equal(after.waitingCount, 1);
  assert.equal(after.queue.waiting[0].queueFirst, undefined);
  overdue.socket.destroy();
});

for (const elapsed of [false, true]) test(`a host-blocked compiler yields without borrowing a holder’s ${elapsed ? 'elapsed' : 'unknown'} duration`, { ...linux, timeout: 10_000 }, async t => {
  const gib = 1024 * 1024;
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const clock = captureRecoveryClock(t);
  const holderPid = 23000;
  const followerPid = 23002;
  const sliceGiB = elapsed ? 38 : 30;
  let holderResident = 0;
  let followerResident = 0;
  let hostFreeWithoutJobs = 46 * gib;
  let outsideGrowth = 0;
  const { root } = await fixture(t, {
    cpuCores: 5,
    readCpuPressure: () => 0,
    readMemory: () => {
      const usedKiB = holderResident + followerResident + outsideGrowth;
      return { availableMemoryKiB: sliceGiB * gib - usedKiB, totalMemoryKiB: 100 * gib,
        hostAvailableMemoryKiB: hostFreeWithoutJobs - usedKiB, hostTotalMemoryKiB: 125 * gib };
    },
    readSlotWorkingSetKiB: pid => pid === holderPid && holderResident > 0 ? holderResident
      : pid === followerPid && followerResident > 0 ? followerResident : null,
    readProcesses: () => new Map([[followerPid, { pid: followerPid, parentPid: 1, pssKiB: followerResident }]]),
  });
  const compiler = (resourceClass, floorGiB, pid, cpuCost, queueFirst = false) => acquire(root, floorGiB * gib, t, {
    className: 'compilation', resourceClass, pid, cpuCost, queueFirst,
    ...(elapsed && pid === holderPid ? { durationClass: 'compilation', p99DurationMs: 1_000 } : {}),
    compilerMemoryMeasurement: true, autoHostMemoryFloorKiB: (25 + floorGiB) * gib,
  });
  const holder = await (await compiler('compilation', 18, holderPid, 1)).start();
  holderResident = 18 * gib;
  await sampleHolderWorkingSet(root, t, holderResident);
  hostFreeWithoutJobs = 38 * gib;
  const head = await compiler('compilation-cli', 15, 23001, 3, true);
  const waiting = await requestAdmissionSample(root);
  assert.equal(waiting.durationHistoryUnavailableCount, elapsed ? 0 : 1);
  assert.equal(waiting.achievableHostAvailableMemoryKiB, 38 * gib);
  assert.equal(waiting.head, null);
  assert.equal(waiting.headWait.check, 'memory-budget');
  assert.equal(waiting.waitingCount, 1);

  const follower = (floorGiB, cpuCost = 1, pid = 23003) => acquire(root, floorGiB * gib, t,
    { cpuCost, pid, queueFirst: true, noWait: true,
      ...(elapsed ? { durationClass: 'validation', p99DurationMs: 2_000 } : {}) });
  if (elapsed) {
    const beforeExpiry = await (await follower(1)).admit();
    assert.equal(beforeExpiry.reserved.backfill, undefined, 'a long follower can start before the holder estimate expires');
    await beforeExpiry.release();
    now += 1_001;
  }
  if (!elapsed) {
    const watch = await request(root, { kind: 'watch', capacity: true });
    t.after(() => watch.socket.destroy());
    const { capacityWatchId } = await watch.next();
    const refused = await (await acquire(root, (sliceGiB - 18 + 1) * gib, t,
      { cpuCost: 1, queueFirst: true, noWait: true, capacityWatchId })).next();
    assert.equal(refused.capacityWatchArmed, true);
    assert.equal(refused.capacityReason, 'memory');
    await clock.tick();
    watch.socket.write(JSON.stringify({ kind: 'sample' }) + '\n');
    assert.equal((await watch.next()).capacityChanged, undefined, 'unchanged slice commitments cannot wake the refused offer');
  }
  const fitting = await (await follower(3, 3)).admit();
  assert.equal(fitting.reserved.backfill, undefined, 'the host-blocked head reserves neither memory nor cores');
  await fitting.release();
  const inside = await (await follower(1, 1, followerPid)).admit();
  assert.equal(inside.reserved.backfill, undefined);
  assert.equal((await requestAdmissionSample(root)).backfillCount, 0);
  assert.equal((await (await follower(sliceGiB - 18)).next()).reason, 'HSTACK_MEMORY_BUSY',
    'the follower’s envelope is charged before it becomes resident');

  await inside.report({ kind: 'slot-started' });
  followerResident = gib;
  outsideGrowth = 2 * gib;
  await clock.tick();
  assert.equal((await (await follower(sliceGiB - 18 - 1)).next()).reason, 'HSTACK_MEMORY_BUSY',
    'outside growth can consume fitting slice capacity');
  outsideGrowth = 0;
  holderResident = 0;
  await holder.release();
  await (await head.admit()).release();
  assert.equal((await requestAdmissionSample(root)).activeCount, 1, 'the follower outlives the head’s grant');
  followerResident = 0;
  await inside.release();
});

test('a running validation leaves usable memory behind a protected head that requires its release', linux, async t => {
  const gib = 1024 * 1024;
  const { root } = await fixture(t, {
    cpuCores: 12, readCpuPressure: () => 0,
    readMemory: () => ({ availableMemoryKiB: 15 * gib, totalMemoryKiB: 22 * gib }),
  });
  const holder = await (await acquire(root, 12 * gib, t, { cpuCost: 1, pid: 23111 })).start();
  const head = await acquire(root, 9 * gib, t, { cpuCost: 3, queueFirst: true, pid: 23112 });
  assert.equal((await requestAdmissionSample(root)).headWait.check, 'memory-budget');
  const light = await (await acquire(root, 2 * gib, t,
    { cpuCost: 1, className: 'focused-validation', noWait: true, pid: 23113 })).admit();
  assert.equal((await (await acquire(root, 2 * gib, t, { cpuCost: 1, noWait: true })).next()).reason,
    'HSTACK_MEMORY_BUSY', 'backfill must still cover the running payload growing to its peak');
  await holder.release();
  const granted = await head.admit();
  await granted.release();
  await light.release();
});

test('a recovered exact duration lets only jobs that end before the protected head pass', { ...linux, timeout: 6000 }, async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const { root, broker, memoryReaders } = await fixture(t);
  const entry = 'node learned-holder.mjs';
  const identity = JSON.stringify(['validation', '.', entry, []]);
  await writeFile(join(root, 'identity-durations.json'), JSON.stringify({ [identity]: [800, 1_000] }));
  const admitted = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const holder = runAdmittedTask({ root, className: 'validation', floorKiB: 70, cpuCost: 1,
    component: '.', entry, repoDir: root, env: {} }, async () => {
    admitted.resolve();
    await finish.promise;
    return 0;
  });
  holder.catch(admitted.reject);
  let successor;
  try {
    await admitted.promise;
    await broker.close();
    now += 100;
    successor = createAdmissionBroker({ root, oldLockPath: join(root, 'old-admission.lock'),
      ...memoryReaders, readCpuCapacity: () => 128 });
    await successor.start();
    const placement = await requestAdmissionSample(root, { kind: 'sample',
      identity: { resourceClass: 'validation', component: '.', entry: 'node next-job.mjs', projects: [], floorKiB: 80 } });
    assert.equal(placement.durationHistoryUnavailableCount, 0, 'the successor loaded the exact holder history');
    assert.equal(placement.expectedStartMs, 900, 'the shared start projection uses recovered holder history');

    const head = await acquire(root, 80, t, { className: 'validation', cpuCost: 1, queueFirst: true });
    // 21 fits beside the 70 holder but would delay the 80 head after release.
    const follower = p99DurationMs => acquire(root, 21, t,
      { durationClass: 'validation', p99DurationMs, cpuCost: 1, noWait: true });
    assert.equal((await (await follower(901)).next()).reason, 'HSTACK_MEMORY_BUSY');
    await (await (await follower(500)).admit()).release();
    now += 901;
    assert.equal((await (await follower(100)).next()).reason, 'HSTACK_MEMORY_BUSY',
      'an elapsed holder duration does not invent a fresh backfill window');
    finish.resolve();
    await holder;
    await (await head.admit()).release();
  } finally {
    finish.resolve();
    await holder;
    await successor?.close();
  }
});

test('the emergency level bounds physical capacity independently of a legacy floor', linux, async t => {
  const { root } = await fixture(t, {
    readMemory: () => ({ availableMemoryKiB: 45, totalMemoryKiB: 50,
      hostAvailableMemoryKiB: 36, hostTotalMemoryKiB: 36 }),
    readCpuPressure: () => 0,
    admitDisk: () => ({ admitted: true }),
  });

  const impossible = await acquire(root, 31, t, { noWait: true });
  assert.equal((await impossible.next()).reason, 'HSTACK_MEMORY_CAPACITY');
  const possible = await acquire(root, 30, t, { autoHostMemoryFloorKiB: emergencyKiB + 31, noWait: true });
  await (await possible.admit()).release();
});

test('a waiting compiler head whose reservation exceeds achievable host memory does not block fitting small jobs', { ...linux, timeout: 10_000 }, async t => {
  const gib = 1024 * 1024;
  // External pressure prevents a 36 GiB grant even after all admitted work drains.
  let baseHostFreeKiB = emergencyKiB + 35 * gib;
  const residentByPid = new Map();
  const currentHostAvailable = () => baseHostFreeKiB - [...residentByPid.values()].reduce((sum, v) => sum + v, 0);
  const { root } = await fixture(t, {
    cpuCores: 128,
    readCpuPressure: () => 0,
    readProcesses: () => new Map([...residentByPid.entries()].map(([pid, pssKiB]) => [pid, { pid, parentPid: 1, pssKiB }])),
    readMemory: () => {
      const avail = currentHostAvailable();
      return { availableMemoryKiB: avail, hostAvailableMemoryKiB: avail, totalMemoryKiB: 128 * gib };
    },
    admitDisk: () => ({ admitted: true }),
  });

  const holder = await (await acquire(root, 4 * gib, t, {
    className: 'validation', pid: 23001, autoHostMemoryFloorKiB: 25 * gib,
    durationClass: 'validation', p99DurationMs: 10_000,
  })).start();
  residentByPid.set(23001, 4 * gib);

  const unachievableCompiler = await acquire(root, 36 * gib, t, {
    className: 'compilation', resourceClass: 'gate-type-coherence', pid: 23002, autoHostMemoryFloorKiB: 61 * gib,
    queueFirst: true, arrivedAt: Date.now() - headReservationDelayMs,
  });
  const initial = await requestAdmissionSample(root);
  assert.equal(initial.waitingCount, 1);
  assert.equal(initial.head, null, 'compiler head above achievable host memory must not hold head reservation');
  const placement = await requestAdmissionSample(root, { kind: 'sample',
    identity: { resourceClass: 'validation', component: '.', entry: 'node probe.test.mjs', projects: ['.'], floorKiB: 27 * gib } });
  assert.equal(placement.expectedStartMs, 0,
    'the runnable 27 GiB arrival must not wait behind the unreachable 36 GiB job');

  const probe = await requestAdmissionSample(root, { kind: 'check', className: 'validation', floorKiB: 2 * gib, cpuCost: 1 });
  assert.equal(probe.kind, 'admitted', 'unachievable compiler head must not block check probes');

  const admittedSmall = [];
  for (const [index, [className, noWait]] of [['validation', true], ['focused-validation', false], ['package-dist', false]].entries()) {
    admittedSmall.push(await (await acquire(root, 2 * gib, t, {
      className, pid: 23010 + index, autoHostMemoryFloorKiB: 25 * gib, noWait,
    })).admit());
  }
  const after = await requestAdmissionSample(root);
  assert.equal(after.activeCount, 4, 'fitting small jobs must still admit when compiler head exceeds achievable host memory');
  assert.equal(after.waitingCount, 1, 'unachievable compiler head stays queued');

  baseHostFreeKiB = 62 * gib;
  residentByPid.delete(23001);
  await holder.release();
  const head = await unachievableCompiler.admit();
  assert.equal(head.admitted.floorKiB, 36 * gib, 'the original compiler takes its turn when host capacity recovers');
  await head.release();
  for (const slot of admittedSmall) await slot.release();
});
