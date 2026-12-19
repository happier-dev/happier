import { describe, expect, it } from 'vitest';

import { createActionOperationRunner } from '@/daemon/actionOperations/actionOperationRunner';
import { createActionOperationStore } from '@/daemon/actionOperations/actionOperationStore';
import { createDaemonAdmissionDrain } from '@/daemon/lifecycle/admissionDrain';
import { getMachineFinitePolicyV1, type MachineFinitePolicyMetadataPortV1 } from '@happier-dev/protocol/machines/machineFinitePolicyV1';
import type { ProjectMemoryDemandV1 } from '@happier-dev/protocol/workspaces/projectSetup/projectMemoryDemandV1';

import { createProjectWorkerAdmission, type ProjectWorkerReservationOutcome } from './projectWorkerAdmission';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(accept => { resolve = accept; });
  return { promise, resolve };
}

const turn = () => new Promise<void>(resolve => setImmediate(resolve));
const success: ProjectWorkerReservationOutcome = { kind: 'process_settled', result: { ok: true, result: { exitCode: 0 } } };
const scope = { accountId: 'requester', machineId: 'target' };

function createHarness(runAtMost: number | null = 1) {
  let policy = { accepting: true, runAtMost };
  let policyReads = 0;
  let holdsAcquired = 0;
  let holdsReleased = 0;
  let memory: { totalBytes: number; availableBytes: number } | null = { totalBytes: 100, availableBytes: 100 };
  const policyPort: MachineFinitePolicyMetadataPortV1 = {
    read: async () => {
      policyReads += 1;
      return { status: 'ready', metadata: { finitePolicyV1: policy }, metadataVersion: 1 };
    },
    compareAndSwap: async () => ({ status: 'unavailable' }),
  };
  const drain = createDaemonAdmissionDrain();
  const admission = createProjectWorkerAdmission({
    machineId: scope.machineId,
    readPolicy: () => getMachineFinitePolicyV1(policyPort),
    admissionDrain: drain,
    readMemory: () => memory,
    holdMemoryDemand: () => {
      holdsAcquired += 1;
      return {
        release: () => { holdsReleased += 1; },
        readFresh: () => memory,
      };
    },
  });
  const store = createActionOperationStore();
  let sequence = 0;
  const runner = createActionOperationRunner({
    store,
    generateOperationId: () => `op-${++sequence}`,
    resolveAction: actionId => ({
      actionId,
      title: 'Run script',
      operation: { version: 1, visibility: 'activity', progress: 'reported', presentation: { onStart: 'current' } },
    }),
  });
  const started: string[] = [];
  const gates = new Map<string, ReturnType<typeof deferred<ProjectWorkerReservationOutcome>>>();

  function run(name: string, demand?: ProjectMemoryDemandV1) {
    const gate = gates.get(name) ?? deferred<ProjectWorkerReservationOutcome>();
    gates.set(name, gate);
    return runner.observe({
      actionId: 'projects.script.run',
      requestId: name,
      input: { name, ...(demand ? { demand } : {}) },
      scope,
      cancellation: 'supported',
      execute: context => {
        if (!context.operationAcceptance) throw new Error('Missing tracked operation');
        return admission.execute({
          operationId: context.operationAcceptance.operationId,
          workspaceRefId: 'worker-copy',
          relationshipId: 'relationship',
          requesterAccountId: scope.accountId,
          signal: context.signal,
          memoryDemand: demand,
          accept: handle => {
            context.publishOwnerUpdate({
              domainRef: {
                kind: 'projectCommand',
                purpose: 'script',
                serverId: 'home',
                machineId: handle.machineId,
                workspaceRefId: handle.workspaceRefId,
                cwd: '/worker-copy',
              },
            });
            context.operationAcceptance?.accept(handle);
          },
          onQueue: ahead => context.updateProgress({ phase: 'queued', current: ahead, total: ahead + 1 }),
          run: async reservation => {
            started.push(name);
            reservation.phase('running');
            context.publishOwnerUpdate({ state: 'running' });
            return await gate.promise;
          },
        });
      },
    });
  }

  return {
    admission,
    runner,
    started,
    gates,
    run,
    policyReads: () => policyReads,
    holdsAcquired: () => holdsAcquired,
    holdsReleased: () => holdsReleased,
    setPolicy: (next: typeof policy) => { policy = next; },
    setMemory: (next: typeof memory) => { memory = next; },
  };
}

describe('projectWorkerAdmission pass-scoped policy and O(1) reservation counters', () => {
  it('reuses one policy read per pump pass across a 1,001-entry memory wake with reverse-order completion, sequential turnovers, and queued load()', async () => {
    const h = createHarness(null);
    h.setMemory({ totalBytes: 100, availableBytes: 10 });
    const count = 1_001;
    const controllers = Array.from({ length: count }, () => new AbortController());
    const accepted = controllers.map(() => deferred<void>());
    const gates = controllers.map(() => deferred<ProjectWorkerReservationOutcome>());
    const launched: number[] = [];
    const results: Promise<unknown>[] = [];
    try {
      for (const [index, controller] of controllers.entries()) {
        results.push(h.admission.execute({
          operationId: `wake-pass-${index}`,
          workspaceRefId: 'worker-copy',
          signal: controller.signal,
          ...(index === 0 ? { memoryDemand: { bytes: 50, basis: { kind: 'declared' } } as const } : {}),
          accept: () => accepted[index]!.resolve(),
          run: async () => {
            launched.push(index);
            return await gates[index]!.promise;
          },
        }));
        await accepted[index]!.promise;
      }
      await turn();
      expect(launched).toEqual([]);

      const readsBeforeWake = h.policyReads();
      h.setMemory({ totalBytes: 100, availableBytes: 100 });
      await h.admission.notifyChanged();

      // Matched work count & strict FIFO launch order on single pass-scoped policy read.
      expect(launched).toHaveLength(count);
      expect(launched[0]).toBe(0);
      expect(launched.at(-1)).toBe(count - 1);
      expect(new Set(launched).size).toBe(count);
      expect(h.policyReads() - readsBeforeWake).toBe(1);

      // Reverse completion order still settles every caller deterministically.
      for (let index = count - 1; index >= 0; index -= 1) {
        gates[index]!.resolve({ kind: 'process_settled', result: { ok: true, result: { index } } });
      }
      const settled = await Promise.all(results);
      expect(settled[0]).toEqual({ ok: true, result: { index: 0 } });
      expect(settled.at(-1)).toEqual({ ok: true, result: { index: count - 1 } });
      expect(await h.admission.load()).toMatchObject({ kind: 'known', running: 0, queued: 0 });
    } finally {
      for (let index = count - 1; index >= 0; index -= 1) {
        controllers[index]!.abort();
        gates[index]!.resolve(success);
      }
      await Promise.all(results);
    }

    const serial = createHarness(1);
    const totalJobs = 21;
    try {
      for (let index = 0; index < totalJobs; index += 1) {
        await serial.run(`serial-${index}`);
      }
      await turn();
      expect(serial.started).toEqual(['serial-0']);

      const readsBeforeLoad = serial.policyReads();
      expect(await serial.admission.load()).toMatchObject({ kind: 'known', running: 1, queued: totalJobs - 1 });
      expect(serial.policyReads() - readsBeforeLoad).toBe(1);

      const readsBeforeDrain = serial.policyReads();
      for (let index = 0; index < totalJobs - 1; index += 1) {
        serial.gates.get(`serial-${index}`)!.resolve(success);
        await turn();
      }
      expect(serial.started).toEqual(Array.from({ length: totalJobs }, (_, index) => `serial-${index}`));
      expect(serial.policyReads() - readsBeforeDrain).toBe(totalJobs - 1);
      serial.gates.get(`serial-${totalJobs - 1}`)!.resolve(success);
      await turn();
      expect(await serial.admission.load()).toMatchObject({ kind: 'known', running: 0, queued: 0 });
    } finally {
      for (const entry of serial.admission.dependencies()) serial.runner.cancel(scope, entry.operationId);
      for (const gate of serial.gates.values()) gate.resolve(success);
      await turn();
    }
  });

  it('invalidates pass policy on mid-pass state notifications and keeps O(1) active/memory custody accurate across partial failures and uncertainty', async () => {
    const h = createHarness(null);
    h.setMemory({ totalBytes: 100, availableBytes: 10 });
    const firstGate = deferred<ProjectWorkerReservationOutcome>();
    const secondGate = deferred<ProjectWorkerReservationOutcome>();
    const fourthGate = deferred<ProjectWorkerReservationOutcome>();
    const firstAccepted = deferred<void>();
    const secondAccepted = deferred<void>();
    const launched: string[] = [];

    const first = h.admission.execute({
      operationId: 'inv-1',
      workspaceRefId: 'worker-copy',
      signal: new AbortController().signal,
      memoryDemand: { bytes: 50, basis: { kind: 'declared' } },
      accept: () => firstAccepted.resolve(),
      onReserved: () => {
        h.setPolicy({ accepting: true, runAtMost: 1 });
        void h.admission.notifyChanged('state');
      },
      run: async () => { launched.push('inv-1'); return await firstGate.promise; },
    });
    const second = h.admission.execute({
      operationId: 'inv-2',
      workspaceRefId: 'worker-copy',
      signal: new AbortController().signal,
      accept: () => secondAccepted.resolve(),
      run: async () => { launched.push('inv-2'); return await secondGate.promise; },
    });
    await firstAccepted.promise;
    await secondAccepted.promise;
    await turn();

    h.setMemory({ totalBytes: 100, availableBytes: 100 });
    await h.admission.notifyChanged();
    await turn();
    expect(launched).toEqual(['inv-1']);
    expect(await h.admission.load()).toMatchObject({ kind: 'known', running: 1, queued: 1, runAtMost: 1 });

    // Restore runAtMost: null; inv-1 resolves uncertain (holds 50 bytes), inv-3 (60 bytes) must stay queued,
    // while inv-4 (20 bytes) runs and fails out-of-order and releases its own 20 bytes cleanly.
    h.setPolicy({ accepting: true, runAtMost: null });
    const thirdController = new AbortController();
    const thirdAccepted = deferred<void>();
    const fourthAccepted = deferred<void>();
    const third = h.admission.execute({
      operationId: 'inv-3',
      workspaceRefId: 'worker-copy',
      signal: thirdController.signal,
      memoryDemand: { bytes: 60, basis: { kind: 'declared' } },
      accept: () => thirdAccepted.resolve(),
      run: async () => { launched.push('inv-3'); return success; },
    });
    try {
      await thirdAccepted.promise;
      firstGate.resolve({ kind: 'outcome_uncertain', result: { ok: false, errorCode: 'stop_unconfirmed', error: 'stop_unconfirmed' } });
      await h.admission.notifyChanged('state');
      await turn();
      expect(launched).toEqual(['inv-1', 'inv-2']);
      expect(await h.admission.load()).toMatchObject({ kind: 'known', running: 2, queued: 1 });

      // Enqueue inv-4 behind inv-3; inv-2 settles cleanly, inv-3 still waits on inv-1's 50 held bytes.
      secondGate.resolve(success);
      await turn();
      expect(launched).toEqual(['inv-1', 'inv-2']);
      expect(await h.admission.load()).toMatchObject({ kind: 'known', running: 1, queued: 1 });

      // Cancel queued inv-3 so inv-4 (20 bytes) becomes head, launches, and settles with a typed partial failure.
      const fourth = h.admission.execute({
        operationId: 'inv-4',
        workspaceRefId: 'worker-copy',
        signal: new AbortController().signal,
        memoryDemand: { bytes: 20, basis: { kind: 'declared' } },
        accept: () => fourthAccepted.resolve(),
        run: async () => { launched.push('inv-4'); return await fourthGate.promise; },
      });
      await fourthAccepted.promise;
      thirdController.abort();
      await expect(third).resolves.toMatchObject({ ok: false, errorCode: 'cancelled' });
      await turn();
      expect(launched).toEqual(['inv-1', 'inv-2', 'inv-4']);
      expect(await h.admission.load()).toMatchObject({ kind: 'known', running: 2, queued: 0 });

      fourthGate.resolve({ kind: 'process_settled', result: { ok: false, errorCode: 'worker_failed', error: 'worker_failed' } });
      await expect(fourth).resolves.toEqual({ ok: false, errorCode: 'worker_failed', error: 'worker_failed' });
      expect(await h.admission.load()).toMatchObject({ kind: 'known', running: 1, queued: 0 });
    } finally {
      thirdController.abort();
      secondGate.resolve(success);
      fourthGate.resolve(success);
      await Promise.all([second, third]);
      await Promise.race([first, turn()]);
    }
  });

  it('honors pre-aborted, queued mid-flight, and onReserved AbortSignal cancellations with zero leaked slots or memory holds', async () => {
    const h = createHarness(null);
    const readsBeforePreAbort = h.policyReads();
    const preAborted = new AbortController();
    preAborted.abort();
    let preAcceptCalls = 0;
    let preRunCalls = 0;
    const preResult = await h.admission.execute({
      operationId: 'pre-aborted',
      workspaceRefId: 'worker-copy',
      signal: preAborted.signal,
      accept: () => { preAcceptCalls += 1; },
      run: async () => { preRunCalls += 1; return success; },
    });
    expect(preResult).toEqual({ ok: false, errorCode: 'cancelled', error: 'cancelled' });
    expect(h.policyReads() - readsBeforePreAbort).toBe(0);
    expect(preAcceptCalls).toBe(0);
    expect(preRunCalls).toBe(0);

    // Mid-flight queued abort of memory-bound head releases memoryHold and unblocks follower.
    h.setMemory({ totalBytes: 100, availableBytes: 10 });
    const headController = new AbortController();
    const headAccepted = deferred<void>();
    const followerAccepted = deferred<void>();
    let headRuns = 0;
    let followerRuns = 0;
    const head = h.admission.execute({
      operationId: 'mid-head',
      workspaceRefId: 'worker-copy',
      signal: headController.signal,
      memoryDemand: { bytes: 50, basis: { kind: 'declared' } },
      accept: () => headAccepted.resolve(),
      run: async () => { headRuns += 1; return success; },
    });
    const follower = h.admission.execute({
      operationId: 'mid-follower',
      workspaceRefId: 'worker-copy',
      signal: new AbortController().signal,
      accept: () => followerAccepted.resolve(),
      run: async () => { followerRuns += 1; return success; },
    });
    await headAccepted.promise;
    await followerAccepted.promise;
    await turn();
    expect(h.holdsAcquired()).toBe(1);
    expect(h.holdsReleased()).toBe(0);

    headController.abort();
    await expect(head).resolves.toEqual({ ok: false, errorCode: 'cancelled', error: 'cancelled' });
    await expect(follower).resolves.toEqual(success.result);
    expect(headRuns).toBe(0);
    expect(followerRuns).toBe(1);
    expect(h.holdsReleased()).toBe(1);

    // Mid-flight onReserved abort releases activeCount & activeHeldBytes immediately so a 70-byte follower fits in 100 bytes.
    h.setMemory({ totalBytes: 100, availableBytes: 100 });
    const reservedAbort = new AbortController();
    let reservedAbortedRuns = 0;
    let nextFollowerRuns = 0;
    const first = h.admission.execute({
      operationId: 'on-reserved-abort',
      workspaceRefId: 'worker-copy',
      signal: reservedAbort.signal,
      memoryDemand: { bytes: 40, basis: { kind: 'declared' } },
      accept: () => undefined,
      onReserved: () => { reservedAbort.abort(); },
      run: async () => { reservedAbortedRuns += 1; return success; },
    });
    const nextFollower = h.admission.execute({
      operationId: 'after-reserved-abort',
      workspaceRefId: 'worker-copy',
      signal: new AbortController().signal,
      memoryDemand: { bytes: 70, basis: { kind: 'declared' } },
      accept: () => undefined,
      run: async () => { nextFollowerRuns += 1; return success; },
    });
    await expect(first).resolves.toEqual({ ok: false, errorCode: 'cancelled', error: 'cancelled' });
    await expect(nextFollower).resolves.toEqual(success.result);
    expect(reservedAbortedRuns).toBe(0);
    expect(nextFollowerRuns).toBe(1);
    expect(await h.admission.load()).toMatchObject({ kind: 'known', running: 0, queued: 0 });
  });
});
