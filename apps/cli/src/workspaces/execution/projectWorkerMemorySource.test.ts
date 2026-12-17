import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { MachineResourcesPolicyV1Schema } from '@happier-dev/protocol/machines/resources/machineResourcesPolicyV1';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createDaemonAdmissionDrain } from '@/daemon/lifecycle/admissionDrain';
import { createMachineVitalsSampler } from '@/daemon/vitals/createMachineVitalsSampler';
import { createMinuteHistoryStore } from '@/daemon/vitals/history/minuteHistoryStore';
import type { MachineVitalsReader } from '@/daemon/vitals/readers/types';

import { createProjectWorkerAdmission, type ProjectWorkerAdmissionRequest } from './projectWorkerAdmission';
import { createProjectWorkerMemorySource } from './projectWorkerMemorySource';

describe('project worker memory admission through the vitals sampler', () => {
  const initialTime = Date.UTC(2026, 9, 10);
  let directory: string;
  let availableBytes = 100;
  let reads = 0;

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(initialTime);
    directory = await mkdtemp(join(tmpdir(), 'happier-worker-memory-'));
    availableBytes = 100;
    reads = 0;
  });
  afterEach(async () => {
    vi.useRealTimers();
    await rm(directory, { recursive: true, force: true });
  });

  async function setup(runAtMost: number | null = null) {
    let policyReads = 0;
    // The OS reader is the system boundary; sampler, memory source and admission are real.
    const readers: MachineVitalsReader = { read: async (input) => {
      reads += 1;
      return {
        state: 'reporting',
        host: { logicalCores: 4, memoryTotalBytes: 100, bootedAt: initialTime - 100_000 },
        sample: {
          v: 1, sampledAt: input.sampledAt, intervalMs: input.intervalMs, cpu: { reported: false, reason: 'unavailable' },
          memory: { reported: true, totalBytes: 100, availableBytes, usedBytes: 100 - availableBytes, pressure: { level: 'calm', source: 'events' } },
          disk: { reported: false, reason: 'unavailable' }, network: { reported: false, reason: 'unavailable' },
        },
        minuteCounters: { monotonicMs: input.monotonicMs, cpu: null, network: null },
      };
    } };
    const historyStore = await createMinuteHistoryStore({ directory, nowMs: () => Date.now() });
    let admission: ReturnType<typeof createProjectWorkerAdmission> | null = null;
    let policy = MachineResourcesPolicyV1Schema.parse({ v: 1 });
    let notifyMonitoring = () => {};
    const sampler = createMachineVitalsSampler({ readers, historyStore, monotonicMs: () => Date.now() - initialTime,
      readPolicy: () => policy, subscribeMonitoring: listener => { notifyMonitoring = listener; return () => {}; },
      onTick: () => { void admission?.notifyChanged('memory'); } });
    const source = createProjectWorkerMemorySource(() => sampler);
    admission = createProjectWorkerAdmission({ machineId: 'machine', admissionDrain: createDaemonAdmissionDrain(),
      readPolicy: async () => {
        policyReads += 1;
        return { status: 'ready', policy: { accepting: true, runAtMost }, metadataVersion: 1, source: 'stored' };
      },
      ...source });
    await sampler.start();
    const advance = async (ms: number) => {
      for (let elapsed = 0; elapsed < ms; elapsed += 1_000) {
        await vi.advanceTimersByTimeAsync(Math.min(1_000, ms - elapsed));
        await sampler.start();
        await vi.advanceTimersByTimeAsync(0);
      }
      await vi.advanceTimersByTimeAsync(0);
    };
    const started: string[] = [];
    const finishers: Array<() => void> = [];
    const queueWorker = (operationId: string, signal: AbortSignal, bytes = 50,
      onQueue?: (ahead: number, block?: Readonly<{ phase: string; label: string }>) => void) => {
      const request: ProjectWorkerAdmissionRequest = { operationId, workspaceRefId: 'worker-copy', signal,
        ...(bytes > 0 ? { memoryDemand: { bytes, basis: { kind: 'declared' } } } : {}),
        accept: () => {}, onQueue,
        run: async () => {
          started.push(operationId);
          await new Promise<void>(resolve => finishers.push(resolve));
          return { kind: 'process_settled', result: { ok: true, result: {} } };
        } };
      return admission!.execute(request);
    };
    return { sampler, advance, started, finishers, queueWorker, policyReads: () => policyReads,
      updateSlots: (slots: number) => { runAtMost = slots; return admission!.notifyChanged(); },
      turnMonitoringOff: () => { policy = { ...policy, monitoring: { ...policy.monitoring, mode: 'off' } }; notifyMonitoring(); },
      enableMonitoring: () => { policy = MachineResourcesPolicyV1Schema.parse({ v: 1 }); notifyMonitoring(); },
    };
  }

  it('does not admit on an old reading, samples at the live cadence while queued, and returns to the minute cadence once admitted', async () => {
    const { sampler, advance, started, finishers, queueWorker } = await setup();
    try {
      await advance(30_000);
      expect(reads).toBe(1);
      // The host filled up after the last minute reading; that reading still says 100 free.
      availableBytes = 10;
      const result = queueWorker('worker', new AbortController().signal);
      await advance(0);
      expect(reads).toBe(2);
      expect(started).toEqual([]);
      await advance(2_000);
      expect(reads).toBe(3);
      expect(started).toEqual([]);
      availableBytes = 80;
      await advance(2_000);
      expect(started).toEqual(['worker']);
      const admittedReads = reads;
      // One settling read at the viewer interval, then nothing until the next minute boundary.
      await advance(2_000);
      expect(reads).toBe(admittedReads + 1);
      const settledReads = reads;
      await advance(20_000);
      expect(reads).toBe(settledReads);
      finishers[0]();
      await result;
    } finally { await sampler.stop(); }
  });

  it('refuses memory-dependent work after monitoring turns off and starts ordinary work behind it', async () => {
    const { sampler, advance, started, finishers, queueWorker, turnMonitoringOff } = await setup();
    const controller = new AbortController();
    try {
      expect(sampler.latest()?.memory).toMatchObject({ reported: true, availableBytes: 100 });
      const readsBeforeOff = reads;
      turnMonitoringOff();
      const memoryJob = queueWorker('memory', controller.signal);
      const ordinaryJob = queueWorker('ordinary', controller.signal, 0);
      await advance(0);
      expect(started).toEqual(['ordinary']);
      await expect(memoryJob).resolves.toMatchObject({ ok: true, result: { kind: 'not_accepted', reason: 'memory_unavailable' } });
      expect(reads).toBe(readsBeforeOff);
      finishers.shift()!();
      await expect(ordinaryJob).resolves.toMatchObject({ ok: true });
    } finally {
      controller.abort();
      finishers.forEach(finish => finish());
      await sampler.stop();
    }
  });

  it('does not reread policy on stable vitals ticks behind a held finite slot', async () => {
    const { sampler, advance, started, finishers, queueWorker, policyReads, updateSlots } = await setup(1);
    const cancel = new AbortController();
    try {
      const holder = queueWorker('holder', new AbortController().signal, 0);
      await advance(0);
      const next = queueWorker('next', new AbortController().signal);
      const cancelled = queueWorker('cancelled', cancel.signal);
      const afterRelease = queueWorker('after-release', new AbortController().signal);
      await advance(0);
      expect(started).toEqual(['holder']);
      const beforeTicks = policyReads();
      const beforeSamples = reads;
      await advance(6_000);
      expect(reads).toBeGreaterThan(beforeSamples);
      expect(policyReads() - beforeTicks).toBe(0);
      expect(started).toEqual(['holder']);

      await updateSlots(2);
      expect(started).toEqual(['holder', 'next']);
      cancel.abort();
      await expect(cancelled).resolves.toMatchObject({ ok: false, errorCode: 'cancelled' });
      finishers.shift()!();
      await holder;
      await advance(0);
      expect(started).toEqual(['holder', 'next', 'after-release']);
      finishers.splice(0).forEach(finish => finish());
      await Promise.all([next, afterRelease]);
    } finally {
      cancel.abort();
      finishers.splice(0).forEach(finish => finish());
      await sampler.stop();
    }
  });

  it('releases the live cadence when a queued worker is cancelled', async () => {
    const { sampler, advance, started, queueWorker } = await setup();
    try {
      await advance(30_000);
      availableBytes = 10;
      const controller = new AbortController();
      const result = queueWorker('worker', controller.signal);
      await advance(4_000);
      const queuedReads = reads;
      expect(queuedReads).toBe(4);
      controller.abort();
      await expect(result).resolves.toMatchObject({ ok: false, errorCode: 'cancelled' });
      await advance(2_000);
      const settledReads = reads;
      expect(settledReads).toBe(queuedReads + 1);
      await advance(20_000);
      expect(reads).toBe(settledReads);
      expect(started).toEqual([]);
    } finally { await sampler.stop(); }
  });

  it('publishes a monitoring-off block only for the accepted head and resumes in FIFO order', async () => {
    const { sampler, advance, started, finishers, queueWorker, turnMonitoringOff, enableMonitoring } = await setup();
    const controller = new AbortController();
    const headReports: Array<[number, Readonly<{ phase: string; label: string }> | undefined]> = [];
    const followerReports: Array<[number, Readonly<{ phase: string; label: string }> | undefined]> = [];
    const results: Array<ReturnType<typeof queueWorker>> = [];
    try {
      availableBytes = 10;
      results.push(queueWorker('memory', controller.signal, 50, (ahead, block) => headReports.push([ahead, block])));
      await advance(0);
      results.push(queueWorker('ordinary', controller.signal, 0, (ahead, block) => followerReports.push([ahead, block])));
      await advance(0);
      expect(headReports).toEqual([[0, undefined]]);
      expect(followerReports).toEqual([[1, undefined]]);
      expect(started).toEqual([]);

      turnMonitoringOff();
      await advance(0);
      expect(headReports).toEqual([[0, undefined], [0, expect.objectContaining({ phase: 'waiting_for_memory_monitoring' })]]);
      turnMonitoringOff();
      await advance(4_000);
      expect(headReports).toHaveLength(2);
      expect(followerReports).toEqual([[1, undefined]]);
      expect(started).toEqual([]);

      availableBytes = 80;
      enableMonitoring();
      await advance(2_000);
      expect(started).toEqual(['memory', 'ordinary']);
      expect(followerReports).toEqual([[1, undefined], [0, undefined]]);
      finishers.splice(0).forEach(finish => finish());
      await expect(Promise.all(results)).resolves.toMatchObject([{ ok: true }, { ok: true }]);
    } finally {
      controller.abort();
      finishers.forEach(finish => finish());
      await Promise.all(results);
      await sampler.stop();
    }
  });
});
