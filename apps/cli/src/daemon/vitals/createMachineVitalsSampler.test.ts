import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createDeferred } from '@/testkit/async/deferred';
import { freemem, tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createMachineVitalsSampler, type MachineVitalsSamplerOptions } from './createMachineVitalsSampler';
import { createMinuteHistoryStore } from './history/minuteHistoryStore';
import { createLinuxMachineVitalsReader } from './readers/linux';
import { createDarwinMachineVitalsReader } from './readers/darwin';
import { createWindowsMachineVitalsReader } from './readers/windows';
import type { ProcessCustodyExecFile } from '@/subprocess/supervision/processCustody';
import { createLinuxVitalsFixture } from './readers/linux.testkit';
import type { MachineVitalsReader, MachineVitalsReaderInput } from './readers/types';
import { MachineVitalsSampleV1Schema, type MachineVitalsSampleV1 } from '@happier-dev/protocol/machines/vitals/machineVitalsSampleV1';
import { MachineVitalsHistoryV1Schema, MachineVitalsMinuteRecordV1Schema } from '@happier-dev/protocol/machines/vitals/machineVitalsHistoryV1';
import { MachineResourcesPolicyV1Schema } from '@happier-dev/protocol/machines/resources/machineResourcesPolicyV1';
import { createMachineResourcesPolicyRuntime } from '../resources/machineResourcesPolicy';
import { createMachineResourceSummary } from '../resources/machineResourceSummary';
import { createDaemonMachineLiveStreamCaptureAdapter } from '../peer/mediation/stream/captureAdapter';
import { createMachineLiveStreamCaptureRegistry } from '../peer/mediation/stream/captureRegistry';
import { MACHINE_VITALS_STREAM_FAMILY, MACHINE_VITALS_STREAM_SOURCES, MachineVitalsStreamUpdateV1Schema } from '@happier-dev/protocol/machines/vitals/machineVitalsRpcV1';
import { registerMachineVitalsLiveStream } from './registerMachineVitalsLiveStream';

// Native OS memory boundary; sampler, reader and accounting remain real.
vi.mock('node:os', async importOriginal => ({ ...await importOriginal<typeof import('node:os')>(), freemem: vi.fn() }));

interface CounterFixture {
    busy: number;
    total: number;
    rx: number;
    tx: number;
    mem: number;
    cpuPct: number | null;
    interfaceId?: string;
    failure?: 'reader_failed' | 'helper_failing';
    lowMemorySignal?: boolean;
    commitUsedBytes?: number;
    commitLimitBytes?: number;
}

describe('createMachineVitalsSampler', () => {
    const initialTime = Date.UTC(2026, 9, 10);
    const policyAtInterval = (intervalMs: number) => {
        const policy = MachineResourcesPolicyV1Schema.parse({ v: 1, monitoring: { intervalMs } });
        return () => policy;
    };
    let directory: string;
    let fixturePath: string;

    beforeEach(async () => {
        vi.useFakeTimers();
        vi.setSystemTime(initialTime);
        directory = await mkdtemp(join(tmpdir(), 'happier-vitals-sampler-'));
        fixturePath = join(directory, 'os-counters.json');
    });
    afterEach(async () => {
        vi.useRealTimers();
        await rm(directory, { recursive: true, force: true });
    });

    async function writeCounters(patch: Partial<CounterFixture> = {}) {
        await writeFile(fixturePath, JSON.stringify({ busy: 0, total: 0, rx: 0, tx: 0, mem: 100, cpuPct: null, ...patch } satisfies CounterFixture));
    }

    async function setup(options: Partial<Omit<MachineVitalsSamplerOptions, 'readers' | 'historyStore'>> = {},
        readBoundary = () => readFile(fixturePath, 'utf8'), observeRead?: (input: MachineVitalsReaderInput) => void) {
        // This fixture reader is a filesystem system boundary, with captured cumulative-counter vectors.
        const reader: MachineVitalsReader = { read: async (input) => {
            observeRead?.(input);
            const fixture = JSON.parse(await readBoundary()) as CounterFixture;
            if (fixture.failure) return { state: 'unavailable', reason: fixture.failure };
            return {
                state: 'reporting',
                host: { logicalCores: 4, memoryTotalBytes: 1000, bootedAt: initialTime - 100_000 },
                sample: {
                    v: 1, sampledAt: input.sampledAt, intervalMs: input.intervalMs,
                    ...(input.overviewExtras ? { sharedMemory: { totalBytes: 500, availableBytes: 500 - fixture.mem } } : {}),
                    cpu: { reported: true, busyPct: fixture.cpuPct },
                    memory: { reported: true, totalBytes: 1000, availableBytes: 1000 - fixture.mem, usedBytes: fixture.mem,
                        pressure: fixture.lowMemorySignal !== undefined || fixture.commitLimitBytes !== undefined
                            ? { level: 'not_reported', source: 'none' } : { level: 'calm', source: 'events' },
                        ...(fixture.lowMemorySignal === undefined ? {} : { lowMemorySignal: fixture.lowMemorySignal }),
                        ...(fixture.commitUsedBytes === undefined ? {} : { commitUsedBytes: fixture.commitUsedBytes }),
                        ...(fixture.commitLimitBytes === undefined ? {} : { commitLimitBytes: fixture.commitLimitBytes }),
                        composition: [{ kind: 'apps' as const, bytes: fixture.mem }] },
                    disk: { reported: false, reason: 'unavailable' },
                    network: { reported: true, rxBps: null, txBps: null },
                },
                minuteCounters: { monotonicMs: input.monotonicMs, cpu: { busy: fixture.busy, total: fixture.total },
                    network: { [`${fixture.interfaceId ?? 'eth0'}:rx`]: fixture.rx, [`${fixture.interfaceId ?? 'eth0'}:tx`]: fixture.tx } },
            };
        } };
        const historyStore = await createMinuteHistoryStore({ directory: join(directory, 'history'), nowMs: () => Date.now() });
        return createMachineVitalsSampler({ readers: reader, historyStore, monotonicMs: () => Date.now() - initialTime, ...options });
    }

    it.each(['1h', '24h', '7d'] as const)('S5-05 reads only the %s projection and today, retaining minute slots at midnight', async range => {
        const minute = 60_000;
        const hour = 60 * minute;
        const now = initialTime + 90_000; // half a minute after midnight's first bucket
        vi.setSystemTime(now);
        const history = await createMinuteHistoryStore({ directory: join(directory, 'bounded-history'), nowMs: () => now });
        const record = (t: number, rx: number) => MachineVitalsMinuteRecordV1Schema.parse({
            t, cpu: 20, cpuMax: 20, mem: 100, memMax: 100, lvl: 'calm', swp: null, rx, tx: 0 });
        await history.append(record(initialTime - hour + 2 * minute, 7));
        await history.append(record(initialTime + minute, 11));
        // Observe the persistence boundary's actual read, keeping the real minute store.
        const minutes = vi.spyOn(history, 'minutes');
        const sampler = createMachineVitalsSampler({
            readers: { read: async () => ({ state: 'unavailable', reason: 'helper_missing' }) },
            historyStore: history, nowMs: () => now,
        });
        const result = sampler.history(range);
        const window = range === '7d' ? 7 * 24 * hour : range === '24h' ? 24 * hour : hour;
        const end = initialTime + (range === '1h' ? minute : range === '24h' ? 5 * minute : 30 * minute);
        expect(minutes).toHaveBeenCalledExactlyOnceWith(Math.min(end - window, initialTime));
        expect(result.today.rxBytes).toBe(11);
        if (range === '1h') expect(result.points.some(point => point?.rx === 7)).toBe(true);
        await sampler.stop();
    });

    it('notifies settled subscribers of failed reads and recovery without emitting a fake sample', async () => {
        await writeCounters({ failure: 'reader_failed' });
        const sampler = await setup({ readPolicy: policyAtInterval(5_000) });
        const settled: ReturnType<typeof sampler.state>[] = [];
        const samples: number[] = [];
        const unsubscribe = sampler.subscribe(() => settled.push(sampler.state()), 'settled');
        const unsubscribeSamples = sampler.subscribe(({ sample }) => samples.push(sample.sampledAt));
        try {
            await sampler.start();
            await vi.advanceTimersByTimeAsync(60_000);
            await sampler.start();
            await writeCounters();
            await vi.advanceTimersByTimeAsync(60_000);
            await sampler.start();

            expect(settled).toEqual([
                { state: 'unavailable', reason: 'reader_failed' },
                { state: 'unavailable', reason: 'reader_failed' },
                { state: 'reporting' },
            ]);
            expect(samples).toEqual([initialTime + 120_000]);
        } finally {
            unsubscribe();
            unsubscribeSamples();
            await sampler.stop();
        }
    });

    it('decides placement from the last two minutes and needs a fresh window after a missing reading', async () => {
        const minute = 60_000;
        await writeCounters({ mem: 990 });
        const reads: number[] = [];
        const sampler = await setup({}, undefined, ({ sampledAt }) => reads.push(sampledAt));
        const careful = { maximumCpuBusyPercent: 75, minimumFreeMemoryPercent: 15 };
        const ordinary = { maximumCpuBusyPercent: 80, minimumFreeMemoryPercent: 15 };
        const observed: string[] = [];
        const unsubscribe = sampler.subscribeLive(() => observed.push(sampler.readPlacementCapacity(careful)));
        async function tick(patch: Partial<CounterFixture>) {
            await writeCounters(patch);
            await vi.advanceTimersByTimeAsync(minute);
            await sampler.start();
            return sampler.readPlacementCapacity(careful);
        }
        try {
            await sampler.start();
            expect(sampler.readPlacementCapacity(careful)).toBe('unreported');
            expect(await tick({ cpuPct: 72, mem: 820 })).toBe('unreported');
            expect(await tick({ cpuPct: 88, mem: 880 })).toBe('full');
            expect(sampler.readPlacementCapacity(ordinary)).toBe('room');
            expect(sampler.readPlacementCapacity({ ...ordinary, maximumCpuBusyPercent: null })).toBe('room');
            expect(sampler.readPlacementCapacity({ minimumFreeMemoryPercent: 16 })).toBe('full');
            expect(await tick({ failure: 'reader_failed' })).toBe('unreported');
            expect(await tick({ cpuPct: 68, mem: 800 })).toBe('unreported');
            expect(await tick({ cpuPct: 68, mem: 800 })).toBe('room');
            expect(await tick({ cpuPct: 68, mem: 800 })).toBe('room');
            expect(observed).toEqual(['unreported', 'unreported', 'full', 'unreported', 'room', 'room']);
            expect(reads).toEqual(Array.from({ length: 7 }, (_, index) => initialTime + index * minute));
        } finally {
            unsubscribe();
            await sampler.stop();
        }
    });

    it('weights the capacity window by elapsed time when a Vitals viewer increases the sample rate', async () => {
        await writeCounters();
        const sampler = await setup();
        try {
            await sampler.start();
            await writeCounters({ cpuPct: 72, mem: 820 });
            await vi.advanceTimersByTimeAsync(60_000);
            await sampler.start();
            await writeCounters({ cpuPct: 88, mem: 880 });
            await vi.advanceTimersByTimeAsync(60_000);
            await sampler.start();
            const release = sampler.demand('live');
            try {
                await writeCounters({ cpuPct: 100, mem: 800 });
                await vi.advanceTimersByTimeAsync(2_000);
                await sampler.start();
                expect(sampler.readPlacementCapacity({ maximumCpuBusyPercent: 82 })).toBe('room');
                expect(sampler.readPlacementCapacity({ maximumCpuBusyPercent: 80 })).toBe('full');
            } finally { release(); }
        } finally { await sampler.stop(); }
    });

    it.each([
        { view: 'summary' as const, intervalMs: 5_000, samples: 12 },
        { view: 'summary' as const, intervalMs: 60_000, samples: 1 },
        { view: 'overview' as const, intervalMs: 2_000, samples: 30 },
        { view: 'overview' as const, intervalMs: 120_000, samples: 0 },
    ])('pushes $samples $view samples in one visible minute and stops at release', async ({ view, intervalMs, samples }) => {
        await writeCounters();
        const serviceAccounting = createDeferred();
        const accountingStarted = createDeferred();
        const sampler = await setup({ readPolicy: policyAtInterval(intervalMs), async readServiceUsage() {
            accountingStarted.resolve();
            await serviceAccounting.promise;
            return [{ serviceId: 'web', cpuPercent: 25, memoryBytes: 256 }];
        } });
        const committedMinutes: number[] = [];
        const unsubscribe = sampler.subscribe(({ minute }) => { if (minute) committedMinutes.push(minute.t); });
        const registry = createMachineLiveStreamCaptureRegistry();
        const retirement = new AbortController();
        registerMachineVitalsLiveStream({ registry, sampler, signal: retirement.signal, readAttention: () => undefined });
        const frames: ReturnType<typeof MachineVitalsStreamUpdateV1Schema.parse>[] = [];
        const stream = {
            streamId: 'visible-minute', sourceMachineId: 'machine', targetMachineId: 'machine',
            streamFamily: MACHINE_VITALS_STREAM_FAMILY,
        };
        try {
            await sampler.start();
            const result = await createDaemonMachineLiveStreamCaptureAdapter(registry).start({
                ...stream, caps: {}, startedAtMs: Date.now(), expiresAtMs: Date.now() + 180_000, nowMs: Date.now,
                startRequest: { ...stream, v: 1, routeKind: 'server_relay', sourceId: MACHINE_VITALS_STREAM_SOURCES[view], caps: {} },
                offerFrame(frame) {
                    expect(frame.sequence).toBe(frames.length + 1);
                    frames.push(MachineVitalsStreamUpdateV1Schema.parse(JSON.parse(Buffer.from(frame.payloadBase64, 'base64').toString())));
                    return { ok: true };
                },
                applyControl: () => ({ ok: true }), emitReceipt: () => {},
            });
            expect(result.ok).toBe(true);
            if (!result.ok) throw new Error(result.reasonCode);
            expect(frames).toEqual([{ v: 1, kind: 'snapshot', snapshot: expect.objectContaining({ state: 'reporting' }) }]);
            for (let i = 0; i < samples - 1; i++) {
                await vi.advanceTimersByTimeAsync(intervalMs);
                await sampler.start();
            }
            await vi.advanceTimersByTimeAsync(Math.min(intervalMs, 60_000));
            await accountingStarted.promise;
            expect.soft(frames, 'the minute-boundary live frame arrives while Service accounting is held').toHaveLength(samples + 1);
            expect(committedMinutes).toHaveLength(0);
            expect(sampler.minutes(initialTime)).toHaveLength(0);
            serviceAccounting.resolve();
            await sampler.start();
            expect(committedMinutes).toEqual([initialTime + 60_000]);
            expect(sampler.minutes(initialTime)[0]?.services).toEqual([{ serviceId: 'web', cpuPercent: 25, memoryBytes: 256 }]);
            expect(frames).toHaveLength(samples + 1);
            if (intervalMs > 60_000) {
                await vi.advanceTimersByTimeAsync(intervalMs - 60_000);
                await sampler.start();
                expect(frames.at(-1)).toMatchObject({ kind: 'sample', sample: { sampledAt: initialTime + intervalMs } });
                expect(committedMinutes).toEqual([initialTime + 60_000, initialTime + intervalMs]);
            }
            for (const update of frames.slice(1)) {
                expect(update.kind).toBe('sample');
                if (update.kind === 'sample') expect(Boolean(update.sample.sharedMemory)).toBe(view === 'overview');
            }
            const delivered = frames.length;
            await result.session.stop();
            await vi.advanceTimersByTimeAsync(Math.max(intervalMs, 60_000));
            await sampler.start();
            expect(frames).toHaveLength(delivered);
        } finally { serviceAccounting.resolve(); unsubscribe(); retirement.abort(); await sampler.stop(); }
    });

    it('samples service accounting only on the existing minute clock, never on history reads', async () => {
        await writeCounters({ mem: 100 });
        let reads = 0;
        const sampler = await setup({ readServiceUsage: async () => {
            // OS fixture boundary: production reads native adapter accounting.
            reads++;
            const fixture = JSON.parse(await readFile(fixturePath, 'utf8')) as CounterFixture;
            return [{ serviceId: 'web', cpuPercent: 150, memoryBytes: fixture.mem }];
        } });
        try {
            await sampler.start();
            for (let i = 0; i < 2; i++) { await vi.advanceTimersByTimeAsync(60_000); await sampler.start(); }
            expect(reads).toBe(2);
            expect(sampler.history('1h', 'web').service!.points.filter(point => point !== null)).toHaveLength(2);
            sampler.history('24h', 'web');
            expect(reads).toBe(2);
        } finally { await sampler.stop(); }
    });

    it('keeps publishing and streaming samples in monotonic order when the wall clock steps backwards', async () => {
        await writeCounters({ mem: 100 });
        let monotonic = 0;
        const sampler = await setup({ monotonicMs: () => monotonic });
        const observed: MachineVitalsSampleV1[] = [];
        const unsubscribe = sampler.subscribe(({ sample }) => observed.push(sample));
        const release = sampler.demand('live');
        try {
            await sampler.start();
            const cursor = sampler.latest()!.sampledAt;
            await writeCounters({ mem: 200 });
            vi.setSystemTime(initialTime - 120_000);
            monotonic = 2_000;
            await vi.advanceTimersByTimeAsync(2_000);
            await sampler.start();
            expect(observed.map(point => point.memory.reported ? point.memory.usedBytes : null)).toEqual([100, 200]);
            expect(sampler.latest()?.memory).toMatchObject({ usedBytes: 200 });
            expect(sampler.samplesSince(cursor)).toEqual([sampler.latest()]);
        } finally {
            release();
            unsubscribe();
            await sampler.stop();
        }
    });

    it('samples approved service accounting on the existing clock with host monitoring off', async () => {
        const reads: MachineVitalsReaderInput[] = [];
        const account = vi.fn(async () => []);
        const policy = MachineResourcesPolicyV1Schema.parse({ v: 1, monitoring: { mode: 'off' } });
        const sampler = await setup({ readPolicy: () => policy, readServiceUsage: account },
            async () => readFile(fixturePath, 'utf8'), input => reads.push(input));
        try {
            await sampler.start();
            sampler.setServiceAccountingDemand(true);
            await vi.advanceTimersByTimeAsync(120_000);
            expect(account.mock.calls).toEqual([[true], [true], [true]]);
            expect(reads).toEqual([]);
            expect(sampler.minutes(initialTime)).toEqual([]);
            sampler.setServiceAccountingDemand(false);
            await vi.advanceTimersByTimeAsync(120_000);
            expect(account).toHaveBeenCalledTimes(3);
        } finally { await sampler.stop(); }
    });

    it('does zero sampling, timer fires and history writes when monitoring is off, then follows deliberate policy and viewing demand', async () => {
        await writeCounters();
        let metadata: Record<string, unknown> = { resourcesPolicyV1: { v: 1, monitoring: { mode: 'off', intervalMs: 3_000 } } };
        let revision = 1;
        const policy = createMachineResourcesPolicyRuntime({ port: {
            read: async () => ({ status: 'ready', metadata, metadataVersion: revision }),
            compareAndSwap: async input => { metadata = input.metadata; revision++; return { status: 'applied', metadata, metadataVersion: revision }; },
        } });
        await policy.reload();
        let fires = 0; let ticks = 0;
        let pendingRead: Promise<void> | undefined;
        let finishRead = () => {};
        const reads: MachineVitalsReaderInput[] = [];
        const options = {
            readPolicy: () => { const snapshot = policy.read(); return snapshot.status === 'ready' ? snapshot.policy : null; },
            subscribeMonitoring: (listener: () => void) => policy.subscribeKey('monitoring', listener),
            setTimeoutFn: (callback: () => void, delay: number) => setTimeout(() => { fires++; callback(); }, delay),
            onTick: () => { ticks++; },
        };
        const sampler = await setup(options, async () => { await pendingRead; return readFile(fixturePath, 'utf8'); }, input => reads.push(input));
        const release = sampler.demandOverview();
        try {
            await sampler.start();
            await vi.advanceTimersByTimeAsync(600_000); await sampler.start();
            expect(reads).toHaveLength(0); expect(fires).toBe(0);
            expect(sampler.minutes(initialTime)).toEqual([]);
            expect(await readdir(join(directory, 'history'))).toEqual([]);
            await policy.set({ expectedRevision: revision, patch: { monitoring: { mode: 'while_viewing' } } });
            await vi.advanceTimersByTimeAsync(0); await sampler.start();
            expect(reads).toHaveLength(1);
            await vi.advanceTimersByTimeAsync(3_000); await sampler.start();
            expect(reads).toHaveLength(2); expect(reads.at(-1)?.intervalMs).toBe(3_000);
            release();
            const hiddenReads = reads.length; const hiddenFires = fires;
            await vi.advanceTimersByTimeAsync(600_000); await sampler.start();
            expect(reads).toHaveLength(hiddenReads); expect(fires).toBe(hiddenFires);
            const releaseLive = sampler.demand('live');
            await policy.set({ expectedRevision: revision, patch: { monitoring: { mode: 'always', intervalMs: 5_000 } } });
            await vi.advanceTimersByTimeAsync(0); await sampler.start();
            expect(reads).toHaveLength(hiddenReads + 1);
            await vi.advanceTimersByTimeAsync(5_000); await sampler.start();
            expect(reads.at(-1)?.intervalMs).toBe(5_000);
            releaseLive();
            await policy.set({ expectedRevision: revision, patch: { monitoring: { mode: 'off' } } });
            const offReads = reads.length; const offFires = fires;
            await vi.advanceTimersByTimeAsync(600_000); await sampler.start();
            expect(reads).toHaveLength(offReads); expect(fires).toBe(offFires);
            const retained = sampler.latest(); const history = sampler.minutes(initialTime); const acceptedTicks = ticks;
            pendingRead = new Promise<void>(resolve => { finishRead = resolve; });
            await policy.set({ expectedRevision: revision, patch: { monitoring: { mode: 'always' } } });
            await vi.advanceTimersByTimeAsync(0);
            expect(reads).toHaveLength(offReads + 1);
            await policy.set({ expectedRevision: revision, patch: { monitoring: { mode: 'off' } } });
            finishRead(); await sampler.start();
            expect(sampler.latest()).toBe(retained);
            expect(sampler.minutes(initialTime)).toEqual(history);
            expect(ticks).toBe(acceptedTicks);
        } finally { finishRead(); release(); await sampler.stop(); policy.stop(); }
    });

    it('reads every minute boundary in Always under Live demand when the selected interval is longer than a minute', async () => {
        await writeCounters();
        const reads: MachineVitalsReaderInput[] = [];
        const sampler = await setup({ readPolicy: policyAtInterval(2_147_483_647 + 1_000) }, undefined, input => reads.push(input));
        const release = sampler.demand('live');
        try {
            await sampler.start();
            for (let minute = 1; minute <= 2; minute++) {
                await vi.advanceTimersByTimeAsync(60_000); await sampler.start();
                expect(reads.at(-1)).toMatchObject({ sampledAt: initialTime + minute * 60_000, intervalMs: 60_000 });
            }
            expect(sampler.minutes(initialTime).map(record => record.t)).toEqual([initialTime + 60_000, initialTime + 120_000]);
        } finally { release(); await sampler.stop(); }
    });

    it('reads once per selected five-minute interval in While viewing and stops when the viewer leaves', async () => {
        await writeCounters();
        const reads: MachineVitalsReaderInput[] = [];
        const policy = MachineResourcesPolicyV1Schema.parse({ v: 1, monitoring: { mode: 'while_viewing', intervalMs: 300_000 } });
        const sampler = await setup({ readPolicy: () => policy }, undefined, input => reads.push(input));
        const release = sampler.demand('live');
        try {
            await sampler.start();
            await vi.advanceTimersByTimeAsync(299_999);
            expect(reads.map(read => read.sampledAt)).toEqual([initialTime]);
            await vi.advanceTimersByTimeAsync(1);
            await sampler.start();
            expect(reads.map(read => [read.sampledAt, read.intervalMs])).toEqual([
                [initialTime, 300_000], [initialTime + 300_000, 300_000],
            ]);
            expect(sampler.minutes(initialTime).map(record => record.t)).toEqual([initialTime + 300_000]);
            release();
            await vi.advanceTimersByTimeAsync(300_000);
            expect(reads).toHaveLength(2);
        } finally { release(); await sampler.stop(); }
    });

    it('reads Overview extras on every selected tick across demand changes', async () => {
        await writeCounters();
        const reads: MachineVitalsReaderInput[] = [];
        const sampler = await setup({}, undefined, input => reads.push(input));
        const releaseSummary = sampler.demand('summary');
        let releaseOverview = () => {};
        try {
            await sampler.start();
            expect(reads[0]?.intervalMs).toBe(2_000);
            releaseOverview = sampler.demandOverview();
            await vi.advanceTimersByTimeAsync(2_000); await sampler.start();
            expect(reads).toHaveLength(2);
            for (let tick = 0; tick < 9; tick++) {
                await writeCounters({ mem: 100 + tick });
                await vi.advanceTimersByTimeAsync(2_000); await sampler.start();
                expect(sampler.latest()?.sharedMemory?.availableBytes).toBe(400 - tick);
            }
            expect(reads.map(read => read.sampledAt - initialTime)).toEqual(
                Array.from({ length: 11 }, (_, index) => index * 2_000),
            );
            expect(reads.filter(read => read.overviewExtras).map(read => read.sampledAt - initialTime)).toEqual(
                Array.from({ length: 10 }, (_, index) => (index + 1) * 2_000),
            );
            releaseOverview(); releaseSummary();
            await vi.advanceTimersByTimeAsync(2_000); await sampler.start();
            expect(reads.at(-1)).toMatchObject({ intervalMs: 60_000, overviewExtras: false });
        } finally { releaseOverview(); releaseSummary(); await sampler.stop(); }
    });

    it('uses the existing cadence for the inotify census until the expanded Vitals stream stops', async () => {
        await writeCounters();
        const reads: MachineVitalsReaderInput[] = [];
        const sampler = await setup({ readPolicy: policyAtInterval(2_000) }, undefined, input => reads.push(input));
        const registry = createMachineLiveStreamCaptureRegistry();
        const retirement = new AbortController();
        registerMachineVitalsLiveStream({ registry, sampler, signal: retirement.signal, readAttention: () => undefined });
        const releaseOverview = sampler.demandOverview();
        try {
            await sampler.start();
            const stream = { streamId: 'vitals-details', sourceMachineId: 'machine', targetMachineId: 'machine',
                streamFamily: MACHINE_VITALS_STREAM_FAMILY };
            const capture = await createDaemonMachineLiveStreamCaptureAdapter(registry).start({
                ...stream, caps: {}, startedAtMs: Date.now(), expiresAtMs: Date.now() + 180_000, nowMs: Date.now,
                startRequest: { ...stream, v: 1, routeKind: 'server_relay', sourceId: MACHINE_VITALS_STREAM_SOURCES.overview_details, caps: {} },
                offerFrame: () => ({ ok: true }), applyControl: () => ({ ok: true }), emitReceipt: () => {},
            });
            expect(capture.ok).toBe(true);
            if (!capture.ok) throw new Error(capture.reasonCode);
            try {
                await vi.advanceTimersByTimeAsync(2_000); await sampler.start();
            } finally { await capture.session.stop(); }
            await vi.advanceTimersByTimeAsync(2_000); await sampler.start();
            expect(reads.map(read => [read.sampledAt - initialTime, read.overviewExtras, read.includeInotify])).toEqual([
                [0, true, false], [2_000, true, true], [4_000, true, false],
            ]);
        } finally { retirement.abort(); releaseOverview(); await sampler.stop(); }
    });

    it('answers immediately and aggregates minutes at the selected 15-second interval while a Live viewer holds demand', async () => {
        await writeCounters();
        const sampler = await setup({ readPolicy: policyAtInterval(15_000) });
        await sampler.start();
        expect(sampler.latest()?.sampledAt).toBe(initialTime);
        const release = sampler.demand('live');
        await writeCounters({ busy: 15, total: 100, rx: 150, tx: 50, cpuPct: 15, mem: 200 });
        await vi.advanceTimersByTimeAsync(15_000);
        await sampler.start();
        expect(sampler.latest()?.sampledAt).toBe(initialTime + 15_000);
        await writeCounters({ busy: 60, total: 200, rx: 600, tx: 200, cpuPct: 90, mem: 300 });
        for (let step = 0; step < 3; step++) {
            await vi.advanceTimersByTimeAsync(15_000);
            await sampler.start();
        }
        expect(sampler.minutes(initialTime)).toEqual([expect.objectContaining({
            t: initialTime + 60_000, cpu: 30, cpuMax: 90, mem: 275, memMax: 300, rx: 600, tx: 200,
        })]);
        release();
        await sampler.stop();
    });

    it.each([0.5, 1, 2])('uses one effective container CPU capacity for live readings and minute history at quota %s', async (quota) => {
        const f = await createLinuxVitalsFixture();
        const historyStore = await createMinuteHistoryStore({ directory: join(directory, 'capacity-history'), nowMs: Date.now });
        await f.put('/proc/self/cgroup', '0::/child\n');
        await f.put('/proc/self/mountinfo', '1 0 0:1 / /sys/fs/cgroup rw - cgroup2 cgroup rw\n');
        await f.put('/sys/fs/cgroup/child/cpu.max', `${quota * 100_000} 100000`);
        await f.put('/sys/fs/cgroup/child/cpu.stat', 'usage_usec 0\nuser_usec 0\nsystem_usec 0\nnr_throttled 0\n');
        const sampler = createMachineVitalsSampler({ readers: createLinuxMachineVitalsReader({ root: f.root }),
            historyStore, monotonicMs: () => Date.now() - initialTime, readPolicy: policyAtInterval(60_000) });
        try {
            await sampler.start();
            const effectiveCores = Math.min(1, quota);
            await f.put('/sys/fs/cgroup/child/cpu.stat', `usage_usec ${effectiveCores * 60_000_000}\nuser_usec ${effectiveCores * 36_000_000}\nsystem_usec ${effectiveCores * 24_000_000}\nnr_throttled 1\n`);
            await vi.advanceTimersByTimeAsync(60_000);
            await sampler.start();
            expect(sampler.host()).toMatchObject({ logicalCores: 1, effectiveCores });
            expect(sampler.latest()?.cpu).toMatchObject({ busyPct: 100, userPct: 60, systemPct: 40, throttled: true });
            expect(sampler.minutes(initialTime)).toEqual([expect.objectContaining({ cpu: 100 })]);
        } finally { await sampler.stop(); await f.cleanup(); }
    });

    it('records Windows low-memory and exhausted commit as Critical for the shared sustained rules', async () => {
        await writeCounters({ lowMemorySignal: true });
        const sampler = await setup({ readPolicy: policyAtInterval(60_000) });
        await sampler.start();
        await vi.advanceTimersByTimeAsync(60_000);
        await sampler.start();
        expect(sampler.minutes(initialTime).at(-1)?.lvl).toBe('critical');
        await writeCounters({ lowMemorySignal: false, commitUsedBytes: 1000, commitLimitBytes: 1000 });
        await vi.advanceTimersByTimeAsync(60_000);
        await sampler.start();
        expect(sampler.minutes(initialTime).at(-1)?.lvl).toBe('critical');
        await writeCounters({ lowMemorySignal: false, commitUsedBytes: 999, commitLimitBytes: 1000 });
        await vi.advanceTimersByTimeAsync(60_000);
        await sampler.start();
        expect(sampler.minutes(initialTime).at(-1)?.lvl).toBe('calm');
        await sampler.stop();
    });

    it('keeps Overview extras exclusive on the shared configured clock and stops that clock on shutdown', async () => {
        await writeCounters();
        const sampler = await setup();
        await sampler.start();
        await vi.advanceTimersByTimeAsync(1_000);
        const releaseLive = sampler.demand('live');
        await vi.advanceTimersByTimeAsync(1_000);
        await sampler.start();
        expect(sampler.latest()?.sampledAt).toBe(initialTime + 2_000);
        expect(sampler.latest()?.memory).toHaveProperty('composition');
        expect(sampler.latest()).not.toHaveProperty('sharedMemory');
        const releaseOverview = sampler.demandOverview();
        await vi.advanceTimersByTimeAsync(0);
        await sampler.start();
        expect(sampler.latest()).not.toHaveProperty('sharedMemory');
        await vi.advanceTimersByTimeAsync(2_000); await sampler.start();
        expect(sampler.latest()?.memory).toHaveProperty('composition');
        expect(sampler.latest()?.sharedMemory).toEqual({ totalBytes: 500, availableBytes: 400 });
        await vi.advanceTimersByTimeAsync(2_000);
        await sampler.start();
        expect(sampler.latest()?.sharedMemory).toEqual({ totalBytes: 500, availableBytes: 400 });
        releaseOverview();
        releaseLive();
        for (let tick = 0; tick < 27; tick++) {
            await vi.advanceTimersByTimeAsync(2_000); await sampler.start();
        }
        expect(sampler.latest()?.sampledAt).toBe(initialTime + 60_000);
        await sampler.stop();
        await vi.advanceTimersByTimeAsync(60_000);
        expect(sampler.latest()?.sampledAt).toBe(initialTime + 60_000);
    });

    it.each(['idle', 'summary', 'processes', 'guard', 'overview', 'on_power', 'scheduled_scan', 'manual_scan', 'scan_disabled'] as const)('enforces the Darwin %s tool spawn budget', async (view) => {
        let usedBytes = 80_000;
        vi.mocked(freemem).mockImplementation(() => 100_000 - usedBytes);
        let wiredPages = 1;
        const execFile = vi.fn<ProcessCustodyExecFile>().mockImplementation(async (command) => ({ stdout: command === '/helper'
            ? JSON.stringify({ v: 1, t: 'vitals-sample', sample: {
                memory: { totalBytes: 100_000, availableBytes: 100_000 - usedBytes, pressureLevel: 'calm', pressureSource: 'kernel_level' },
                volumes: [], interfaces: [],
            } }) : command === '/usr/bin/vm_stat'
                ? `Mach Virtual Memory Statistics: (page size of 4096 bytes)\nPages wired down: ${wiredPages}.\nPages occupied by compressor: 1.\nFile-backed pages: 1.\n`
                : command === '/usr/bin/pmset' ? "Now drawing from 'AC Power'\n" : '', stderr: '' }));
        const readers = createDarwinMachineVitalsReader({ executablePath: '/helper', execFile, readCpuTimes: () => [{ user: 1, system: 1, idle: 1 }] });
        const historyStore = await createMinuteHistoryStore({ directory: join(directory, 'darwin-history'), nowMs: Date.now });
        // A due scan is an enabled power-dependent policy even without a viewed tab.
        const at = new Date(initialTime);
        const scheduledTime = [at.getHours(), at.getMinutes()].map(value => String(value).padStart(2, '0')).join(':');
        let policy = MachineResourcesPolicyV1Schema.parse({ v: 1, guard: { keepAwake: view === 'on_power' ? 'on_power' : 'off' },
            storage: { wholeDiskEnabled: view === 'scheduled_scan' || view === 'manual_scan', scheduledScan: view === 'scheduled_scan' || view === 'scan_disabled'
                ? { weekday: at.getDay(), time: scheduledTime, onlyOnPower: true } : null } });
        const needsPolicyPower = view === 'on_power' || view === 'scheduled_scan' || view === 'manual_scan';
        const sampler = createMachineVitalsSampler({ readers, historyStore, monotonicMs: () => Date.now() - initialTime, readPolicy: () => policy });
        const count = (command: string, arg?: string) => execFile.mock.calls.filter(([name, args]) => name === command && (arg === undefined || args[1] === arg)).length;
        await sampler.start();
        expect(count('/usr/bin/vm_stat')).toBe(0);
        expect(count('/usr/bin/pmset', 'batt')).toBe(needsPolicyPower ? 1 : 0);
        const release = view === 'overview' ? sampler.demandOverview()
            : view === 'processes' ? sampler.demand('live') : view === 'summary' || view === 'guard' ? sampler.demand('summary') : () => {};
        try {
            await vi.advanceTimersByTimeAsync(0);
            await sampler.start();
            // Two viewers still share the same read, including a simultaneous summary surface.
            const releaseSecond = view === 'overview' ? sampler.demandOverview() : () => {};
            const releaseSummary = view === 'overview' ? sampler.demand('summary') : () => {};
            for (let t = 2_000; t <= 14_000; t += 2_000) {
                usedBytes += 100;
                wiredPages++;
                await vi.advanceTimersByTimeAsync(2_000);
                await sampler.start();
                if (view === 'overview') {
                    const memory = sampler.latest()?.memory;
                    if (!memory?.reported) throw new Error('Memory unavailable');
                    expect(memory.usedBytes).toBe(usedBytes);
                    expect(memory.composition?.find((part) => part.kind === 'wired')?.bytes).toBe(wiredPages * 4_096);
                    expect(memory.composition?.reduce((sum, part) => sum + part.bytes, 0)).toBe(memory.usedBytes);
                }
            }
            expect(count('/usr/bin/vm_stat')).toBe(view === 'overview' ? 7 : 0);
            expect(count('/usr/bin/pmset', 'therm')).toBe(view === 'overview' ? 1 : 0);
            expect(count('/usr/bin/pmset', 'batt')).toBe(view === 'overview' || needsPolicyPower ? 1 : 0);
            expect(count('/usr/sbin/ioreg')).toBe(view === 'overview' ? 1 : 0);
            const visible = view === 'overview' || view === 'processes' || view === 'summary' || view === 'guard';
            expect(count('/helper')).toBe(visible ? 8 : 1);
            await vi.advanceTimersByTimeAsync(4_000);
            await sampler.start();
            expect(count('/usr/bin/vm_stat')).toBe(view === 'overview' ? 9 : 0);
            expect(count('/usr/bin/pmset', 'therm')).toBe(view === 'overview' ? 2 : 0);
            expect(count('/usr/bin/pmset', 'batt')).toBe(view === 'overview' ? 2 : needsPolicyPower ? 1 : 0);
            expect(count('/usr/sbin/ioreg')).toBe(view === 'overview' ? 2 : 0);
            releaseSecond();
            releaseSummary();
            release();
            const vmRequests = count('/usr/bin/vm_stat');
            const releaseProcesses = sampler.demand('live');
            await vi.advanceTimersByTimeAsync(2_000);
            await sampler.start();
            expect(count('/usr/bin/vm_stat')).toBe(vmRequests);
            expect(sampler.latest()?.memory).not.toHaveProperty('composition');
            releaseProcesses();
            await vi.advanceTimersByTimeAsync(43_000);
            await sampler.start();
            expect(count('/usr/bin/pmset', 'batt')).toBe(view === 'overview' || needsPolicyPower ? 2 : 0);
            if (needsPolicyPower) expect(sampler.latest()?.power).toEqual({ onAC: true });
            policy = MachineResourcesPolicyV1Schema.parse({ v: 1, guard: { keepAwake: 'on' } });
            const batteryReads = count('/usr/bin/pmset', 'batt');
            await vi.advanceTimersByTimeAsync(60_000);
            await sampler.start();
            expect(count('/usr/bin/pmset', 'batt')).toBe(batteryReads);
            expect(sampler.latest()?.power).toBeUndefined();
        } finally {
            release();
            await sampler.stop();
        }
    });

    it('backs helper failure off to the minute and keeps the previous good sample', async () => {
        await writeCounters();
        const sampler = await setup();
        await sampler.start();
        const release = sampler.demand('live');
        await writeCounters({ failure: 'helper_failing' });
        await vi.advanceTimersByTimeAsync(2_000);
        await sampler.start();
        expect(sampler.state()).toEqual({ state: 'unavailable', reason: 'helper_failing' });
        expect(sampler.latest()?.sampledAt).toBe(initialTime);
        await writeCounters({ busy: 60, total: 100, rx: 300, tx: 600 });
        await vi.advanceTimersByTimeAsync(59_000);
        expect(sampler.state()).toEqual({ state: 'unavailable', reason: 'helper_failing' });
        await vi.advanceTimersByTimeAsync(1_000);
        await sampler.start();
        expect(sampler.state()).toEqual({ state: 'reporting' });
        expect(sampler.latest()?.sampledAt).toBe(initialTime + 62_000);
        release();
        await sampler.stop();
    });

    it('samples once a minute while a Services list is the only monitoring viewer', async () => {
        const policy = MachineResourcesPolicyV1Schema.parse({ v: 1, monitoring: { mode: 'while_viewing', intervalMs: 2_000 } });
        const reads: number[] = [];
        const sampler = await setup({ readPolicy: () => policy }, async () =>
            JSON.stringify({ busy: 20, total: 100, rx: 30, tx: 60, mem: 100, cpuPct: null } satisfies CounterFixture),
        input => reads.push(input.intervalMs));
        await sampler.start();
        const release = sampler.demand('service_list');
        try {
            await vi.advanceTimersByTimeAsync(60_000);
            expect(reads).toEqual([60_000, 60_000]);
            release();
            await vi.advanceTimersByTimeAsync(60_000);
            expect(reads).toHaveLength(2);
        } finally {
            release();
            await sampler.stop();
        }
    });

    it('preserves helper backoff when a watch renews before its first successful sample', async () => {
        const policy = MachineResourcesPolicyV1Schema.parse({ v: 1, monitoring: { mode: 'while_viewing', intervalMs: 2_000 } });
        const starts: number[] = [];
        let counters: CounterFixture = { busy: 0, total: 0, rx: 0, tx: 0, mem: 100, cpuPct: null, failure: 'helper_failing' };
        const sampler = await setup({ readPolicy: () => policy }, async () => JSON.stringify(counters), input => starts.push(input.sampledAt));
        await sampler.start();
        let release = sampler.demandWatch('summary', -1);
        try {
            await vi.advanceTimersByTimeAsync(20);
            expect(sampler.state()).toEqual({ state: 'unavailable', reason: 'helper_failing' });
            expect(sampler.latest()).toBeNull();
            expect(starts).toEqual([initialTime]);

            release(true);
            // The failed observation is the delivered position, even though no sample exists yet.
            release = sampler.demandWatch('summary', starts[0]);
            counters = { busy: 60, total: 100, rx: 300, tx: 600, mem: 100, cpuPct: null };
            await vi.advanceTimersByTimeAsync(59_979);
            expect(starts).toEqual([initialTime]);
            expect(sampler.state()).toEqual({ state: 'unavailable', reason: 'helper_failing' });
            await vi.advanceTimersByTimeAsync(1);
            expect(starts).toEqual([initialTime, initialTime + 60_000]);
            expect(sampler.state()).toEqual({ state: 'reporting' });
            expect(sampler.latest()?.sampledAt).toBe(initialTime + 60_000);
        } finally {
            release(false);
            await sampler.stop();
        }
    });

    it.each(['live-control', 'summary-watch'] as const)('preserves reader intervals and minute accounting on Always after %s leaves', async mode => {
        const intervalMs = 2_000;
        const reads: { elapsedMs: number; intervalMs: number }[] = [];
        const sampler = await setup({ readPolicy: policyAtInterval(intervalMs) }, async () => {
            const elapsed = reads.at(-1)?.elapsedMs ?? 0;
            return JSON.stringify({ busy: elapsed, total: elapsed * 2, rx: elapsed, tx: elapsed,
                mem: 100, cpuPct: null } satisfies CounterFixture);
        }, input => { reads.push({ elapsedMs: input.sampledAt - initialTime, intervalMs: input.intervalMs }); });
        const demand = () => mode === 'live-control' ? sampler.demand('live')
            : sampler.demandWatch('summary', sampler.observation()?.sampledAt ?? -1);
        let release = demand();
        try {
            await sampler.start();
            await vi.advanceTimersByTimeAsync(20);
            release(true);
            release = demand();
            await vi.advanceTimersByTimeAsync(intervalMs);
            await sampler.start();
            release(false);
            await vi.advanceTimersByTimeAsync(60_000 - (Date.now() - initialTime));
            await sampler.start();
            expect(reads).toEqual([
                { elapsedMs: 0, intervalMs }, { elapsedMs: 2_000, intervalMs }, { elapsedMs: 4_000, intervalMs },
                { elapsedMs: 6_000, intervalMs: 60_000 }, { elapsedMs: 60_000, intervalMs: 60_000 },
            ]);
            expect(sampler.minutes(initialTime)).toMatchObject([{ t: initialTime + 60_000, cpu: 50, rx: 60_000, tx: 60_000 }]);
        } finally { release(false); await sampler.stop(); }
    });

    it('records unavailable minute rates after counter reset or an interface change, then recovers', async () => {
        await writeCounters({ busy: 200, total: 500, rx: 1000, tx: 500 });
        const sampler = await setup({ readPolicy: policyAtInterval(60_000) });
        await sampler.start();
        await writeCounters({ busy: 1, total: 100, rx: 100, tx: 100, interfaceId: 'eth1' });
        await vi.advanceTimersByTimeAsync(60_000);
        await sampler.start();
        expect(sampler.minutes(initialTime)[0]).toMatchObject({ cpu: null, rx: null, tx: null });
        await writeCounters({ busy: 51, total: 200, rx: 500, tx: 200, interfaceId: 'eth1' });
        await vi.advanceTimersByTimeAsync(60_000);
        await sampler.start();
        expect(sampler.minutes(initialTime)[1]).toMatchObject({ cpu: 50, rx: 400, tx: 100 });
        await sampler.stop();
    });

    it('keeps a pending OS read single flight and shutdown waits for it', async () => {
        await writeCounters();
        let finishRead!: () => void;
        const gate = new Promise<void>((resolve) => { finishRead = resolve; });
        let activeReads = 0;
        let maximumReads = 0;
        const sampler = await setup({}, async () => {
            activeReads++;
            maximumReads = Math.max(maximumReads, activeReads);
            await gate;
            const content = await readFile(fixturePath, 'utf8');
            activeReads--;
            return content;
        });
        const started = sampler.start();
        const release = sampler.demand('live');
        await vi.advanceTimersByTimeAsync(60_000);
        let stopped = false;
        const stopping = sampler.stop().then(() => { stopped = true; });
        expect(stopped).toBe(false);
        finishRead();
        await Promise.all([started, stopping]);
        expect(maximumReads).toBe(1);
        expect(sampler.latest()?.sampledAt).toBe(initialTime);
        expect(stopped).toBe(true);
        release();
    });

    it('journals the intended minute when a timer runs late and does not fabricate stale rates after sleep', async () => {
        await writeCounters();
        let delay = 0;
        const sampler = await setup({ nowMs: () => Date.now() + delay, monotonicMs: () => Date.now() + delay - initialTime,
            readPolicy: policyAtInterval(60_000) });
        await sampler.start();
        await writeCounters({ busy: 50, total: 100, rx: 500, tx: 200 });
        delay = 5;
        await vi.advanceTimersByTimeAsync(60_000);
        await sampler.start();
        expect(sampler.latest()?.sampledAt).toBe(initialTime + 60_005);
        expect(sampler.minutes(initialTime)[0]).toMatchObject({ t: initialTime + 60_000, cpu: 50,
            rx: 500 * 60_000 / 60_005, tx: 200 * 60_000 / 60_005 });
        // A suspended process misses two minute boundaries; the old counters cannot explain a fresh minute.
        delay = 120_005;
        await writeCounters({ busy: 80, total: 200, rx: 1500, tx: 900 });
        await vi.advanceTimersByTimeAsync(60_000);
        await sampler.start();
        expect(sampler.minutes(initialTime)[1]).toMatchObject({ t: initialTime + 240_000, cpu: null, rx: null, tx: null });
        await sampler.stop();
    });

    it('keeps the live cadence anchored across slow OS reads and watch re-arms', async () => {
        const fixture = await createLinuxVitalsFixture();
        const store = await createMinuteHistoryStore({ directory: join(directory, 'slow-linux-history'), nowMs: Date.now });
        let delayed = false;
        let tick: (() => void) | undefined;
        const sampler = createMachineVitalsSampler({
            readers: createLinuxMachineVitalsReader({ root: fixture.root, statfs: async () => {
                // OS capacity enumeration consumes real sampling time, not a suspended timer.
                if (!delayed) { delayed = true; vi.setSystemTime(Date.now() + 3_000); }
                return { bsize: 4096, blocks: 1000, bfree: 500, bavail: 500, files: 100, ffree: 50 };
            } }),
            historyStore: store, monotonicMs: () => Date.now() - initialTime,
            onTick: () => tick?.(),
        });
        try {
            await sampler.start();
            const release = sampler.demand('live');
            await fixture.put('/proc/stat', 'cpu 110 30 40 450 70 0 0 10 0 0\ncpu0 110 30 40 450 70 0 0 10 0 0\nbtime 100\n');
            const sampled = new Promise<MachineVitalsSampleV1 | null>(resolve => { tick = () => resolve(sampler.latest()); });
            await vi.advanceTimersByTimeAsync(2_000);
            const firstLive = await sampled;
            expect(firstLive?.cpu).toMatchObject({ reported: true, busyPct: 30 });
            expect(firstLive?.sampledAt).toBe(initialTime + 3_000);
            expect(firstLive?.intervalMs).toBe(2_000);
            release();
        } finally {
            await sampler.stop();
            await fixture.cleanup();
        }
    });

    it.each([
        { name: 'extras after timer jitter', offset: 0, jitterAt: 14_000, duration: 18_000, rearmAt: Infinity },
        { name: 'the aligned minute', offset: 45_500, jitterAt: Infinity, duration: 16_500, rearmAt: Infinity },
        { name: 'a watch re-arm at the aligned minute', offset: 15_500, jitterAt: Infinity, duration: 48_500, rearmAt: 44_000 },
    ])('keeps valid live counter spans around $name', async ({ offset, jitterAt, duration, rearmAt }) => {
        vi.setSystemTime(initialTime + offset);
        const fixture = await createLinuxVitalsFixture();
        const historyStore = await createMinuteHistoryStore({ directory: join(directory, 'counter-spacing-history'), nowMs: Date.now });
        let jitter = 0;
        const writeOsCounters = async () => {
            const ticks = Math.floor((Date.now() + jitter - initialTime) / 10);
            await fixture.put('/proc/stat', `cpu ${1_000 + ticks} 0 0 ${5_000 + ticks} 0 0 0 0 0 0\ncpu0 ${1_000 + ticks} 0 0 ${5_000 + ticks} 0 0 0 0 0 0\nbtime 100\n`);
            await fixture.put('/proc/net/dev', `eth0: ${10_000 + ticks} 0 0 0 0 0 0 0 ${20_000 + ticks} 0 0 0 0 0 0 0\n`);
        };
        const observations: MachineVitalsSampleV1[] = [];
        const sampler = createMachineVitalsSampler({
            readers: createLinuxMachineVitalsReader({ root: fixture.root }), historyStore,
            nowMs: () => Date.now() + jitter,
            monotonicMs: () => Date.now() + jitter - initialTime,
            setTimeoutFn: (callback, delay) => setTimeout(() => {
                // Clock/OS timer boundary: one callback arrives 100 ms late.
                if (Date.now() >= initialTime + jitterAt) jitter = 100;
                callback();
            }, delay),
        });
        try {
            await writeOsCounters();
            await sampler.start();
            const releaseSummary = sampler.demand('summary');
            let release = sampler.demandOverview();
            const unsubscribe = sampler.subscribe(({ sample }) => observations.push(sample));
            for (let elapsed = 0; elapsed < duration; elapsed += 500) {
                // RPC demand ends when its answer resolves, before the next watch arrives.
                if (elapsed === rearmAt) release();
                if (elapsed === rearmAt + 1_000) release = sampler.demandOverview();
                await writeOsCounters();
                await vi.advanceTimersByTimeAsync(500);
                await sampler.start();
            }
            const ordinary = observations.filter(sample => sample.sampledAt >= initialTime + offset + 2_000);
            expect(ordinary.length).toBeGreaterThan(1);
            expect(ordinary.filter(sample => sample.cpu.reported && sample.cpu.busyPct === null).map(sample => sample.sampledAt - initialTime)).toEqual([]);
            expect(ordinary.filter(sample => sample.network.reported && (sample.network.rxBps === null || sample.network.txBps === null)).map(sample => sample.sampledAt - initialTime)).toEqual([]);
            if (offset > 0) expect(sampler.minutes(initialTime).at(-1)?.t).toBe(initialTime + 60_000);
            unsubscribe();
            release();
            releaseSummary();
        } finally { await sampler.stop(); await fixture.cleanup(); }
    });

    it('keeps each live memory composition with its own reading between extras reads and drops it for cgroup memory', async () => {
        const fixture = await createLinuxVitalsFixture();
        const historyStore = await createMinuteHistoryStore({ directory: join(directory, 'composition-history'), nowMs: Date.now });
        const sampler = createMachineVitalsSampler({
            readers: createLinuxMachineVitalsReader({ root: fixture.root }), historyStore,
            monotonicMs: () => Date.now() - initialTime,
        });
        try {
            await sampler.start();
            const release = sampler.demandOverview();
            await vi.advanceTimersByTimeAsync(0);
            await sampler.start();
            for (const available of [35_000, 30_000, 45_000]) {
                await fixture.put('/proc/meminfo', `MemTotal: 100000 kB\nMemAvailable: ${available} kB\nAnonPages: 20000 kB\nSlab: 2000 kB\nSReclaimable: 1000 kB\n`);
                await vi.advanceTimersByTimeAsync(2_000);
                await sampler.start();
                const memory = sampler.latest()!.memory;
                expect(memory.reported).toBe(true);
                if (!memory.reported) throw new Error('Expected measured memory');
                expect(memory.usedBytes).toBe((100_000 - available) * 1024);
                expect(memory.composition?.reduce((sum, part) => sum + part.bytes, 0)).toBe(memory.usedBytes);
                expect(MachineVitalsSampleV1Schema.parse(sampler.latest())).toEqual(sampler.latest());
            }
            // A cgroup working set cannot use a host-wide /proc/meminfo decomposition.
            await fixture.put('/proc/self/mountinfo', '1 0 0:1 / /sys/fs/cgroup rw - cgroup2 cgroup rw\n');
            await fixture.put('/sys/fs/cgroup/memory.max', '50000000');
            await fixture.put('/sys/fs/cgroup/memory.current', '30000000');
            await fixture.put('/sys/fs/cgroup/memory.stat', 'inactive_file 10000000\n');
            await vi.advanceTimersByTimeAsync(2_000);
            await sampler.start();
            expect(sampler.latest()?.memory).toMatchObject({ limitSource: 'cgroup', usedBytes: 20_000_000 });
            expect(sampler.latest()?.memory).not.toHaveProperty('composition');
            release();
        } finally { await sampler.stop(); await fixture.cleanup(); }
    });

    it.each([4_600, 11_000])('journals honest rates through a %s ms re-arm, extras and minute frontiers', async (gap) => {
        const fixture = await createLinuxVitalsFixture();
        const historyDirectory = join(directory, 'honest-history');
        const historyStore = await createMinuteHistoryStore({ directory: historyDirectory, nowMs: Date.now });
        let pending: { at: number; callback: () => void } | null = null;
        const writeOsCounters = async () => {
            const t = Date.now() - initialTime;
            await fixture.put('/proc/stat', `cpu ${1_000 + t} 0 0 ${5_000 + t} 0 0 0 0 0 0\ncpu0 ${1_000 + t} 0 0 ${5_000 + t} 0 0 0 0 0 0\nbtime 100\n`);
            const excluded = t === 60_000 || t > 20_000 && t % 4_000 !== 0;
            await fixture.put('/proc/net/dev', `eth0: ${10_000 + t} 0 0 0 0 0 0 0 ${20_000 + t * 2} 0 0 0 0 0 0 0\n${excluded ? 'veth0: 1 0 0 0 0 0 0 0 1 0 0 0 0 0 0 0\n' : ''}`);
        };
        const sampler = createMachineVitalsSampler({
            readers: createLinuxMachineVitalsReader({ root: fixture.root }), historyStore,
            monotonicMs: () => Date.now() - initialTime,
            setTimeoutFn: (callback, delay) => { pending = { at: Date.now() + delay, callback }; return {}; },
            clearTimeoutFn: () => { pending = null; },
        });
        const fire = async () => {
            if (!pending) throw new Error('No sampler timer');
            const { at, callback } = pending;
            pending = null;
            vi.setSystemTime(at);
            await writeOsCounters();
            callback();
            await sampler.start();
        };
        const assertRate = () => expect(sampler.latest()).toMatchObject({ cpu: { busyPct: 50 }, network: { rxBps: 1_000, txBps: 2_000 } });
        let release = () => {};
        try {
            await writeOsCounters();
            await sampler.start();
            release = sampler.demand('live');
            await fire();
            assertRate();
            release();
            vi.setSystemTime(Date.now() + gap);
            release = sampler.demand('live');
            await fire();
            assertRate();
            release();
            release = sampler.demandOverview();
            await fire(); // First extras read can be at the same instant as the preceding reading.
            while (sampler.latest()!.sampledAt < initialTime + 120_000) {
                await fire();
                assertRate();
            }
            expect(sampler.minutes(initialTime)).toMatchObject([
                { t: initialTime + 60_000, cpu: 50, rx: 60_000, tx: 120_000 },
                { t: initialTime + 120_000, cpu: 50, rx: 60_000, tx: 120_000 },
            ]);
            const history = sampler.history('1h');
            expect(history.points.filter(point => point && point.t >= initialTime + 2_000)
                .every(point => point?.cpu === 50 && point.rx !== null && point.tx !== null)).toBe(true);
            const restored = await createMinuteHistoryStore({ directory: historyDirectory, nowMs: Date.now });
            expect(restored.minutes(initialTime)).toEqual(sampler.minutes(initialTime));
        } finally { release(); await sampler.stop(); await fixture.cleanup(); }
    });

    it.each(['linux', 'darwin', 'win32'] as const)('keeps same-interface resets out of History and Today on %s', async platform => {
        const fixture = platform === 'linux' ? await createLinuxVitalsFixture() : undefined;
        const historyDirectory = join(directory, 'network-reset');
        const names = platform === 'darwin' ? ['en0', 'en1', 'en2']
            : platform === 'win32' ? ['Ethernet', 'Wi-Fi', 'Ethernet 2'] : ['eth0', 'eth1', 'eth2'];
        let traffic: readonly (readonly [number, number])[] = [];
        const setTraffic = async (counters: typeof traffic) => {
            traffic = counters;
            await fixture?.put('/proc/net/dev', counters.map(([rx, tx], i) =>
                `${names[i]}: ${rx} 0 0 0 0 0 0 0 ${tx} 0 0 0 0 0 0 0\n`).join(''));
        };
        const execFile: ProcessCustodyExecFile = async command => ({ stdout: command === '/helper'
            ? JSON.stringify({ v: 1, t: 'vitals-sample', sample: {
                cpu: [{ idle: 100, user: 50, system: 20 }],
                memory: { totalBytes: 100_000, ...(platform === 'win32' ? { availableBytes: 40_000 } : {}),
                    pressureLevel: 'not_reported', pressureSource: 'none' },
                volumes: [],
                interfaces: traffic.map(([rxBytes, txBytes], i) =>
                    ({ id: platform === 'darwin' ? `${i + 1}:${names[i]}` : String(i + 1), name: names[i], rxBytes, txBytes, included: true })),
            } }) : '', stderr: '' });
        vi.mocked(freemem).mockReturnValue(40_000);
        const nativeOptions = { executablePath: '/helper', execFile };
        const open = async () => createMachineVitalsSampler({
            readers: fixture ? createLinuxMachineVitalsReader({ root: fixture.root })
                : platform === 'darwin' ? createDarwinMachineVitalsReader(nativeOptions)
                    : createWindowsMachineVitalsReader(nativeOptions),
            historyStore: await createMinuteHistoryStore({ directory: historyDirectory, nowMs: Date.now }),
            monotonicMs: () => Date.now() - initialTime,
            readPolicy: policyAtInterval(60_000),
        });
        let sampler = await open();
        const tick = async (counters: typeof traffic) => {
            await setTraffic(counters);
            await vi.advanceTimersByTimeAsync(60_000);
            await sampler.start();
        };
        const lastMinute = () => sampler.minutes(initialTime).at(-1);
        try {
            await setTraffic([[100, 200], [0, 0]]);
            await sampler.start();
            await tick([[5, 10], [300, 600]]);
            expect(sampler.latest()?.network).toMatchObject({ reported: true, rxBps: null, txBps: null });
            expect(lastMinute()).toMatchObject({ t: initialTime + 60_000, rx: null, tx: null });
            expect(lastMinute()).not.toHaveProperty('observedNetworkBytes');

            await tick([[15, 30], [330, 660]]);
            expect(lastMinute()).toMatchObject({ rx: 40, tx: 80, observedNetworkBytes: { rx: 40, tx: 80 } });
            await tick([[25, 50], [360, 720], [1000, 2000]]);
            expect(lastMinute()).toMatchObject({ rx: null, tx: null });
            await tick([[35, 70], [390, 780]]);
            expect(lastMinute()).toMatchObject({ rx: null, tx: null });

            await sampler.stop();
            await vi.advanceTimersByTimeAsync(60_000);
            await setTraffic([[500, 1000], [600, 1200]]);
            sampler = await open();
            await sampler.start();
            await tick([[510, 1020], [620, 1240]]);
            const history = MachineVitalsHistoryV1Schema.parse(sampler.history('1h'));
            expect(history.points).toContainEqual(expect.objectContaining({ t: initialTime + 60_000, rx: null, tx: null }));
            expect(history.points).toContainEqual(expect.objectContaining({ t: initialTime + 120_000, rx: 40, tx: 80 }));
            expect(history.today).toEqual({ rxBytes: 70, txBytes: 140 });
        } finally {
            await sampler.stop();
            await fixture?.cleanup();
        }
    });

    it.each(['decrease', 'counted_interface', 'expired'] as const)('preserves an honest journal gap after %s', async (change) => {
        const fixture = await createLinuxVitalsFixture();
        const historyStore = await createMinuteHistoryStore({ directory: join(directory, 'reset-history'), nowMs: Date.now });
        let elapsed = 0;
        const sampler = createMachineVitalsSampler({
            readers: createLinuxMachineVitalsReader({ root: fixture.root }), historyStore,
            nowMs: () => Date.now() + elapsed,
            monotonicMs: () => Date.now() + elapsed - initialTime,
            readPolicy: policyAtInterval(60_000),
        });
        try {
            await sampler.start();
            await fixture.put('/proc/stat', 'cpu 200 20 30 500 50 0 0 10 0 0\ncpu0 200 20 30 500 50 0 0 10 0 0\nbtime 100\n');
            await fixture.put('/proc/net/dev', 'eth0: 61000 0 0 0 0 0 0 0 62000 0 0 0 0 0 0 0\n');
            await vi.advanceTimersByTimeAsync(60_000);
            await sampler.start();
            expect(sampler.minutes(initialTime).at(-1)?.rx).toBe(60_000);
            const id = change === 'counted_interface' ? 'eth1' : 'eth0';
            const bytes = change === 'decrease' ? 1 : 121_000;
            if (change === 'expired') elapsed = 60_001;
            await fixture.put('/proc/net/dev', `${id}: ${bytes} 0 0 0 0 0 0 0 ${bytes} 0 0 0 0 0 0 0\n`);
            await vi.advanceTimersByTimeAsync(60_000);
            await sampler.start();
            expect(sampler.latest()?.network).toMatchObject({ rxBps: null, txBps: null });
            expect(sampler.minutes(initialTime).at(-1)).toMatchObject({ rx: null, tx: null });
        } finally { await sampler.stop(); await fixture.cleanup(); }
    });

    it('keeps minute-history network rates averaged over actual late-read spans', async () => {
        const fixture = await createLinuxVitalsFixture();
        const historyStore = await createMinuteHistoryStore({ directory: join(directory, 'late-history'), nowMs: Date.now });
        let lateness = 0;
        const sampler = createMachineVitalsSampler({
            readers: createLinuxMachineVitalsReader({ root: fixture.root }), historyStore,
            nowMs: () => Date.now() + lateness,
            monotonicMs: () => Date.now() + lateness - initialTime,
            readPolicy: policyAtInterval(60_000),
        });
        try {
            await sampler.start();
            lateness = 11_000;
            await fixture.put('/proc/net/dev', 'eth0: 72000 0 0 0 0 0 0 0 144000 0 0 0 0 0 0 0\n');
            await vi.advanceTimersByTimeAsync(60_000);
            await sampler.start();
            expect(sampler.latest()?.network).toMatchObject({ rxBps: 1_000, txBps: 2_000 });
            expect(sampler.minutes(initialTime).at(-1)).toMatchObject({ t: initialTime + 60_000, rx: 60_000, tx: 120_000 });
            const live = MachineVitalsHistoryV1Schema.parse(sampler.history('1h')).points.at(-1);
            expect(live).toMatchObject({ rx: 60_000, tx: 120_000, rxObservedMs: 60_000, txObservedMs: 60_000 });
            // The next read aligns to the 2m boundary, 49 s after the 11 s-late read.
            await fixture.put('/proc/net/dev', 'eth0: 121000 0 0 0 0 0 0 0 242000 0 0 0 0 0 0 0\n');
            await vi.advanceTimersByTimeAsync(49_000);
            await sampler.start();
            expect(sampler.minutes(initialTime).at(-1)).toMatchObject({ t: initialTime + 120_000, rx: 60_000, tx: 120_000 });
        } finally { await sampler.stop(); await fixture.cleanup(); }
    });

    it('totals actual Today traffic when a minute read is three seconds late and sampling restarts', async () => {
        const fixture = await createLinuxVitalsFixture();
        const historyDirectory = join(directory, 'today-restart');
        let lateness = 0;
        const open = async () => createMachineVitalsSampler({
            readers: createLinuxMachineVitalsReader({ root: fixture.root }),
            historyStore: await createMinuteHistoryStore({ directory: historyDirectory, nowMs: Date.now }),
            nowMs: () => Date.now() + lateness,
            monotonicMs: () => Date.now() + lateness - initialTime,
            readPolicy: policyAtInterval(60_000),
        });
        let sampler = await open();
        try {
            await sampler.start();
            lateness = 3_000;
            await fixture.put('/proc/net/dev', 'eth0: 64000 0 0 0 0 0 0 0 128000 0 0 0 0 0 0 0\n');
            await vi.advanceTimersByTimeAsync(60_000);
            await sampler.start();
            const first = sampler.minutes(initialTime).at(-1)!;
            expect(first).toMatchObject({ t: initialTime + 60_000 });
            await sampler.stop();

            lateness = 0;
            await vi.advanceTimersByTimeAsync(60_000); // No traffic while the sampler is stopped.
            sampler = await open();
            await sampler.start();
            await fixture.put('/proc/net/dev', 'eth0: 74000 0 0 0 0 0 0 0 148000 0 0 0 0 0 0 0\n');
            await vi.advanceTimersByTimeAsync(60_000);
            await sampler.start();
            const history = MachineVitalsHistoryV1Schema.parse(sampler.history('1h'));
            expect(history.points).toContainEqual(expect.objectContaining({ t: first.t, rx: first.rx, tx: first.tx }));
            expect(history.today).toEqual({ rxBytes: 73_000, txBytes: 146_000 });
        } finally {
            await sampler.stop();
            await fixture.cleanup();
        }
    });

    describe('sampling cadence', () => {
        const MINUTE = 60_000;
        // The fixture reader is real file I/O: settle each read before moving the clock on.
        const advance = async (sampler: Awaited<ReturnType<typeof setup>>, ms: number) => {
            for (let elapsed = 0; elapsed < ms; elapsed += 1_000) {
                await vi.advanceTimersByTimeAsync(Math.min(1_000, ms - elapsed));
                await sampler.start();
            }
        };
        const readCount = async (sampler: Awaited<ReturnType<typeof setup>>, reads: MachineVitalsReaderInput[], ms: number) => {
            const before = reads.length;
            await advance(sampler, ms);
            return reads.length - before;
        };
        const expectNoHistoryGaps = (sampler: Awaited<ReturnType<typeof setup>>, fromMinute: number, toMinute: number) => {
            const times = sampler.minutes(initialTime).map(record => record.t);
            const expected = Array.from({ length: toMinute - fromMinute + 1 }, (_, index) => initialTime + (fromMinute + index) * MINUTE);
            expect(times).toEqual(expected);
        };

        it('reads once per minute boundary while nobody watches live, without drift from slow reads', async () => {
            await writeCounters();
            const reads: MachineVitalsReaderInput[] = [];
            const sampler = await setup({}, undefined, input => reads.push(input));
            try {
                await sampler.start();
                expect(reads).toHaveLength(1);
                expect(reads[0]).toMatchObject({ intervalMs: MINUTE });
                expect(await readCount(sampler, reads, 3 * MINUTE)).toBe(3);
                expect(reads.slice(1).map(read => read.sampledAt)).toEqual([1, 2, 3].map(minutes => initialTime + minutes * MINUTE));
                expect(reads.at(-1)).toMatchObject({ intervalMs: MINUTE });
                expectNoHistoryGaps(sampler, 1, 3);
            } finally { await sampler.stop(); }
        });

        it.each([5_000, MINUTE])('shares the selected %s ms cadence between Summary and Overview', async interval => {
            await writeCounters();
            const reads: MachineVitalsReaderInput[] = [];
            const sampler = await setup({ readPolicy: policyAtInterval(interval) }, undefined, input => reads.push(input));
            try {
                await sampler.start();
                const releaseSummary = sampler.demand('summary');
                const ticks = MINUTE / interval;
                expect(await readCount(sampler, reads, MINUTE)).toBe(ticks);
                const releaseOverview = sampler.demandOverview();
                const cursor = sampler.latest()!.sampledAt;
                expect(await readCount(sampler, reads, MINUTE)).toBe(ticks);
                expect(reads.slice(-ticks).every(read => read.intervalMs === interval && read.overviewExtras)).toBe(true);
                expect(sampler.samplesSince(cursor, 'summary')).toHaveLength(ticks);
                releaseOverview();
                releaseSummary();
                await advance(sampler, MINUTE); // Includes a possible settling read.
                expect(await readCount(sampler, reads, 2 * MINUTE)).toBe(2);
                expectNoHistoryGaps(sampler, 1, 5);
            } finally { await sampler.stop(); }
        });

        it('keeps the live interval after a two-hour viewer cursor leaves the ring', async () => {
            await writeCounters();
            const interval = 120 * MINUTE;
            const sampler = await setup({ readPolicy: policyAtInterval(interval) });
            try {
                await sampler.start();
                const cursor = sampler.latest()!.sampledAt;
                for (let minute = 1; minute < 120; minute++) {
                    await vi.advanceTimersByTimeAsync(MINUTE);
                    await sampler.start();
                }
                expect(sampler.minutes(cursor)).toHaveLength(119);
                expect(sampler.samplesSince(cursor).length).toBeGreaterThan(0);
                expect(sampler.samplesSince(cursor, 'summary')).toEqual([]);
                await vi.advanceTimersByTimeAsync(MINUTE);
                await sampler.start();
                expect(sampler.samplesSince(cursor, 'summary').map(sample => sample.sampledAt))
                    .toEqual([cursor + interval]);
            } finally { await sampler.stop(); }
        });

        it('reads at the selected interval while a Live or Overview viewer holds demand, and stops when it leaves', async () => {
            await writeCounters();
            const reads: MachineVitalsReaderInput[] = [];
            const sampler = await setup({}, undefined, input => reads.push(input));
            try {
                await sampler.start();
                // A viewer arriving mid-interval gets an immediate read.
                await advance(sampler, 30_000);
                const beforeLive = reads.length;
                const releaseLive = sampler.demand('live');
                await vi.advanceTimersByTimeAsync(0); await sampler.start();
                expect(reads).toHaveLength(beforeLive + 1);
                expect(reads.at(-1)).toMatchObject({ intervalMs: 2_000 });
                expect(await readCount(sampler, reads, 10_000)).toBe(5);
                // Overview demand alone also keeps the fast clock.
                releaseLive();
                const releaseOverview = sampler.demandOverview();
                expect(await readCount(sampler, reads, 10_000)).toBe(5);
                releaseOverview();
                // The viewer left: one settling read stamped at the slow cadence, then minute boundaries only.
                const settled = await readCount(sampler, reads, 2_000);
                expect(settled).toBe(1);
                expect(reads.at(-1)).toMatchObject({ intervalMs: MINUTE });
                expect(await readCount(sampler, reads, MINUTE)).toBe(1);
                expectNoHistoryGaps(sampler, 1, 1);
            } finally { await sampler.stop(); }
        });

        it('keeps a minute record at every boundary across viewer transitions', async () => {
            await writeCounters({ busy: 0, total: 0 });
            const sampler = await setup();
            try {
                await sampler.start();
                await writeCounters({ busy: 60, total: 600 });
                await advance(sampler, MINUTE);
                // Viewer arrives mid-minute, leaves just before the next boundary.
                await advance(sampler, 40_000);
                const release = sampler.demand('live');
                await advance(sampler, 19_000);
                release();
                // The last fast read can land right before the boundary; the boundary is still read.
                await writeCounters({ busy: 120, total: 1200 });
                await advance(sampler, 1_000);
                await writeCounters({ busy: 180, total: 1800 });
                await advance(sampler, MINUTE);
                await writeCounters({ busy: 240, total: 2400 });
                await advance(sampler, MINUTE);
                expectNoHistoryGaps(sampler, 1, 4);
                expect(sampler.minutes(initialTime).map(record => record.cpu)).toEqual([10, 10, 10, 10]);
            } finally { await sampler.stop(); }
        });

        it('reads the next minute boundary even when a read overruns it', async () => {
            await writeCounters();
            let finishRead!: () => void;
            let holding = false;
            const reads: MachineVitalsReaderInput[] = [];
            const sampler = await setup({ readPolicy: policyAtInterval(7_000) }, async () => {
                if (holding) await new Promise<void>(resolve => { finishRead = resolve; });
                return readFile(fixturePath, 'utf8');
            }, input => reads.push(input));
            const release = sampler.demand('live');
            try {
                await sampler.start();
                await advance(sampler, 55_000);
                // The 56 s read overruns the 1m boundary and the viewer leaves meanwhile.
                holding = true;
                await vi.advanceTimersByTimeAsync(1_000);
                expect(reads.at(-1)?.sampledAt).toBe(initialTime + 56_000);
                release();
                await vi.advanceTimersByTimeAsync(5_000);
                holding = false;
                finishRead();
                await sampler.start();
                await vi.advanceTimersByTimeAsync(0); await sampler.start();
                expect(reads.at(-1)?.sampledAt).toBe(initialTime + 61_000);
                await advance(sampler, 2 * MINUTE);
                expectNoHistoryGaps(sampler, 1, 3);
            } finally { release(); await sampler.stop(); }
        });

        it('raises a memory-pressure attention within one slow interval with no viewer', async () => {
            await writeCounters();
            const sampler = await setup();
            const summary = createMachineResourceSummary({ sampler, readNearlyFull: () => null, onError: (error) => { throw error; } });
            try {
                await sampler.start();
                summary.refresh();
                expect(summary.getSummary()?.attention.level).toBe('calm');
                await writeCounters({ lowMemorySignal: true });
                await advance(sampler, MINUTE);
                summary.refresh();
                expect(summary.getSummary()?.attention).toMatchObject({ level: 'needs_you', reasons: [expect.objectContaining({ kind: 'memory_pressure' })] });
            } finally { summary.stop(); await sampler.stop(); }
        });
    });

    it('composes the real Linux reader and persistent minute journal', async () => {
        const fixture = await createLinuxVitalsFixture();
        try {
            const historyDirectory = join(directory, 'linux-history');
            const store = await createMinuteHistoryStore({ directory: historyDirectory, nowMs: Date.now });
            const sampler = createMachineVitalsSampler({
                readers: createLinuxMachineVitalsReader({ root: fixture.root }), historyStore: store,
                monotonicMs: () => Date.now() - initialTime,
                readPolicy: policyAtInterval(60_000),
            });
            await sampler.start();
            await fixture.put('/proc/stat', 'cpu 110 30 40 450 70 0 0 10 0 0\ncpu0 110 30 40 450 70 0 0 10 0 0\nbtime 100\n');
            await fixture.put('/proc/net/dev', 'eth0: 3000 0 0 0 0 0 0 0 6000 0 0 0 0 0 0 0\n');
            await vi.advanceTimersByTimeAsync(60_000);
            await sampler.start();
            expect(sampler.minutes(initialTime)[0]).toMatchObject({ cpu: 30, mem: 61_440_000, rx: 2000, tx: 4000 });
            expect(MachineVitalsSampleV1Schema.parse(sampler.latest())).toEqual(sampler.latest());
            const serialized = await readFile(join(historyDirectory, 'minutes-2026-10-10.jsonl'), 'utf8');
            const persisted: unknown[] = serialized.trim().split('\n').map(line => JSON.parse(line));
            expect(persisted.map(record => MachineVitalsMinuteRecordV1Schema.parse(record))).toEqual(sampler.minutes(initialTime));
            await sampler.stop();
            const restored = await createMinuteHistoryStore({ directory: historyDirectory, nowMs: Date.now });
            expect(restored.minutes(initialTime)).toEqual(sampler.minutes(initialTime));
        } finally {
            await rm(fixture.root, { recursive: true, force: true });
        }
    });
});
