import { isDeepStrictEqual } from 'node:util';
import type { MachineVitalsHistoryV1, MachineVitalsHostFactsV1, MachineVitalsMinuteRecordV1, MachineVitalsSampleV1 } from '@happier-dev/protocol';
import { effectiveMachineMemoryPressureV1 } from '@happier-dev/protocol/machines/vitals/effectiveMachineMemoryPressureV1';
import { MachineResourcesPolicyV1Schema, type MachineResourcesPolicyV1 } from '@happier-dev/protocol/machines/resources/machineResourcesPolicyV1';
import type { MachineServiceUsageV1, MachineVitalsHistoryPointV1 } from '@happier-dev/protocol/machines/vitals/machineVitalsHistoryV1';
import type { MachineVitalsWatchView } from '@happier-dev/protocol/machines/vitals/machineVitalsRpcV1';

import { logger } from '@/ui/logger';

import { downsampleMachineVitalsHistory, machineVitalsHistoryWindow } from './history/downsample';
import type { MinuteHistoryStore } from './history/minuteHistoryStore';
import { createCounterRateReader } from './readers/counterRates';
import type { MachineVitalsMinuteCountersV1, MachineVitalsReader, MachineVitalsReaderResult } from './readers/types';
import { omitMachineVitalsInotify } from './projectMachineVitalsRead';

import { MACHINE_SERVICE_USAGE_INTERVAL_MS } from '@happier-dev/protocol/actions/specs/machine/services';

const MINUTE_MS = MACHINE_SERVICE_USAGE_INTERVAL_MS;
export const MACHINE_VITALS_LIVE_INTERVAL_MS = 2_000;
const HOUR_MS = 60 * MINUTE_MS;
const PLACEMENT_CAPACITY_WINDOW_MS = 2 * MINUTE_MS;

type TimerHandle = Readonly<{ unref?: () => void }>;
type SampleEvent = Readonly<{ sample: MachineVitalsSampleV1; minute?: MachineVitalsMinuteRecordV1 }>;
type SamplerSubscription = Readonly<
    { phase: 'sample'; notify: (event: SampleEvent) => void }
    | { phase: 'settled'; notify: () => void }
>;

export type MachineVitalsSamplerState = { state: 'reporting' } | Extract<MachineVitalsReaderResult, { state: 'unavailable' }>;
export type MachinePlacementLoadLimits = Readonly<{
    [Limit in keyof MachineResourcesPolicyV1['capacity']]?: MachineResourcesPolicyV1['capacity'][Limit] | null;
}>;
export type MachinePlacementCapacity = 'full' | 'room' | 'unreported';
export interface MachineVitalsSamplerOptions {
    readers: MachineVitalsReader;
    readServiceUsage?: (automaticOnly?: boolean) => Promise<readonly MachineServiceUsageV1[]>;
    historyStore: MinuteHistoryStore;
    nowMs?: () => number;
    monotonicMs?: () => number;
    setTimeoutFn?: (callback: () => void, delayMs: number) => TimerHandle;
    clearTimeoutFn?: (handle: TimerHandle) => void;
    onError?: (error: unknown) => void;
    onStateChange?: (state: MachineVitalsSamplerState) => void;
    readPolicy?: () => MachineResourcesPolicyV1 | null;
    subscribeMonitoring?: (listener: () => void) => () => void;
    /** Accepted reads, including repeated failures; consumers reuse the sampler clock. */
    onTick?: () => void;
}

export interface MachineVitalsSampler {
    start(): Promise<void>;
    stop(): Promise<void>;
    latest(): MachineVitalsSampleV1 | null;
    observation(): Readonly<{ sampledAt: number; intervalMs: number }> | null;
    host(): MachineVitalsHostFactsV1 | null;
    state(): MachineVitalsSamplerState;
    isSampling(): boolean;
    isMonitoringOff(): boolean;
    readPlacementCapacity(limits: MachinePlacementLoadLimits): MachinePlacementCapacity;
    subscribePlacementRecovery(listener: () => void): () => void;
    setServiceAccountingDemand(needed: boolean): void;
    subscribeSampling(listener: () => void): () => void;
    /** Observe the published live point as soon as it enters the ring. */
    subscribeLive(listener: (sample: MachineVitalsSampleV1) => void): () => void;
    /** Observe a sample after minute accounting, with a minute when accepted into history. */
    subscribe(listener: (event: SampleEvent) => void): () => void;
    /** Observe each settled tick, including repeated reader failures. */
    subscribe(listener: () => void, phase: 'settled'): () => void;
    demand(view: 'summary' | 'live' | 'service_list'): () => void;
    demandOverview(includeInotify?: boolean): () => void;
    /** A successful parked reply can resume its accounting from the delivered cursor. */
    demandWatch(view: MachineVitalsWatchView, cursor: number): (rearming: boolean) => void;
    hasMinutes(): boolean;
    /** Settles once the minute the newest live point closes is in history; live points go out before that write. */
    minuteStored(): Promise<void>;
    minutes(sinceMs: number): readonly MachineVitalsMinuteRecordV1[];
    /** How often a viewer is sent a point; minute reads for history go on in between. */
    deliveryIntervalMs(): number;
    samplesSince(cursor: number, view?: MachineVitalsWatchView): readonly MachineVitalsSampleV1[];
    history(range: MachineVitalsHistoryV1['range'], serviceId?: string, replica?: number): MachineVitalsHistoryV1;
}

export function createMachineVitalsSampler(input: MachineVitalsSamplerOptions): MachineVitalsSampler {
    const nowMs = input.nowMs ?? Date.now;
    const monotonicMs = input.monotonicMs ?? (() => performance.now());
    const onError = input.onError ?? ((error: unknown) => logger.debug('[machine vitals] sampling failed', error));
    // The daemon's real clock is Node's; shared UI ambient types also declare a numeric browser timer.
    const setTimeoutFn = input.setTimeoutFn ?? ((callback, delayMs) => {
        const schedule: (callback: () => void, delayMs: number) => NodeJS.Timeout = globalThis.setTimeout;
        return schedule(callback, delayMs);
    });
    const clearTimeoutFn = input.clearTimeoutFn ?? ((handle) => clearTimeout(handle as NodeJS.Timeout));
    const liveListeners = new Set<(sample: MachineVitalsSampleV1) => void>();
    const listeners = new Set<SamplerSubscription>();
    const samplingListeners = new Set<() => void>();
    const defaultPolicy = input.readPolicy ? null : MachineResourcesPolicyV1Schema.parse({ v: 1 });
    const readPolicy = input.readPolicy ?? (() => defaultPolicy);
    const ring: Array<Readonly<{ sample: MachineVitalsSampleV1; monotonicAt: number }>> = [];
    let currentState: MachineVitalsSamplerState = { state: 'reporting' };
    let latest: MachineVitalsSampleV1 | null = null;
    let host: MachineVitalsHostFactsV1 | null = null;
    let timer: TimerHandle | null = null;
    let reading: Promise<void> | null = null;
    let minutePending = false;
    let lastReadStartedAt: number | null = null;
    let lastReadSampledAt = 0;
    let lastReadIntervalMs: number = MACHINE_VITALS_LIVE_INTERVAL_MS;
    let viewerDepartedAt: number | null = null;
    let running = false;
    let summaries = 0;
    let lives = 0;
    let placementRecoveries = 0;
    let overviews = 0;
    let inotifyViewers = 0;
    let serviceLists = 0;
    let serviceAccountingDemand = false;
    let serviceAccountingMinute: number | undefined;
    let releaseMonitoring: (() => void) | null = null;
    let cpuCounterDelta = createCounterRateReader();
    let networkCounterDelta = createCounterRateReader();
    let boundaryAt: number | null = null;
    let lastBucketMinute: number | null = null;
    let bucket: MachineVitalsSampleV1[] = [];
    let capacityBaselineAt: number | null = null;
    let capacityAverage: { cpu: number | null; freeMemory: number | null } | undefined;

    function averagePlacementWindow(start: number, baseline: number) {
        let cpu = 0;
        let freeMemory = 0;
        let hasCpu = true;
        let hasMemory = true;
        for (let index = ring.length - 1; index >= 0; index--) {
            const { sample, monotonicAt } = ring[index];
            if (monotonicAt <= start) break;
            const previousAt = Math.max(baseline, ring[index - 1]?.monotonicAt ?? baseline);
            if (sample.intervalMs > PLACEMENT_CAPACITY_WINDOW_MS || monotonicAt - previousAt > PLACEMENT_CAPACITY_WINDOW_MS) {
                return { cpu: null, freeMemory: null };
            }
            // Samples close their observation interval. A Live viewer may shorten the next one.
            const elapsed = monotonicAt - Math.max(start, previousAt);
            if (sample.cpu.reported && sample.cpu.busyPct !== null) cpu += elapsed * sample.cpu.busyPct;
            else hasCpu = false;
            if (sample.memory.reported && sample.memory.totalBytes > 0) {
                freeMemory += elapsed * (sample.memory.availableBytes * 100 / sample.memory.totalBytes);
            } else hasMemory = false;
        }
        return { cpu: hasCpu ? cpu / PLACEMENT_CAPACITY_WINDOW_MS : null,
            freeMemory: hasMemory ? freeMemory / PLACEMENT_CAPACITY_WINDOW_MS : null };
    }

    function readPlacementCapacity(limits: MachinePlacementLoadLimits): MachinePlacementCapacity {
        const policy = readPolicy()?.capacity;
        const newest = ring.at(-1);
        if (!sampling || !policy || !newest || capacityBaselineAt === null) return 'unreported';
        const start = newest.monotonicAt - PLACEMENT_CAPACITY_WINDOW_MS;
        if (start < capacityBaselineAt || monotonicMs() - newest.monotonicAt >= PLACEMENT_CAPACITY_WINDOW_MS) return 'unreported';
        capacityAverage ??= averagePlacementWindow(start, capacityBaselineAt);
        const { cpu, freeMemory } = capacityAverage;
        if ((cpu !== null && cpu > (limits.maximumCpuBusyPercent ?? policy.maximumCpuBusyPercent))
            || (freeMemory !== null && freeMemory < (limits.minimumFreeMemoryPercent ?? policy.minimumFreeMemoryPercent))) return 'full';
        return cpu === null || freeMemory === null ? 'unreported' : 'room';
    }

    const samplingAllowed = () => {
        const monitoring = readPolicy()?.monitoring;
        return monitoring !== undefined && monitoring.mode !== 'off'
            && (monitoring.mode === 'always' || lives + summaries + overviews + serviceLists + placementRecoveries > 0);
    };
    const isSampling = () => running && samplingAllowed();
    const isMonitoringOff = () => readPolicy()?.monitoring.mode === 'off';
    let sampling = false;
    function publishSampling() {
        const next = isSampling();
        if (next === sampling) return;
        sampling = next;
        for (const listener of samplingListeners) {
            try { listener(); } catch (error) { onError(error); }
        }
    }
    const selectedInterval = () => readPolicy()?.monitoring.intervalMs ?? MACHINE_VITALS_LIVE_INTERVAL_MS;
    const helperFailing = () => currentState.state === 'unavailable' && currentState.reason === 'helper_failing';
    // Visible views share the selected cadence. Always also keeps the minute cadence.
    const hasViewers = () => summaries + lives + overviews > 0;
    const usesViewerInterval = () => hasViewers()
        && (readPolicy()?.monitoring.mode === 'while_viewing' || selectedInterval() < MINUTE_MS);
    const cadence = () => helperFailing() ? Math.max(MINUTE_MS, selectedInterval())
        : usesViewerInterval() ? selectedInterval() : MINUTE_MS;

    const changeState = (state: MachineVitalsSamplerState) => {
        if (state.state === currentState.state && (state.state === 'reporting'
            || (currentState.state === 'unavailable' && state.reason === currentState.reason))) return;
        currentState = state;
        input.onStateChange?.(state);
    };

    function schedule(): void {
        if (timer) clearTimeoutFn(timer);
        timer = null;
        if (!running || reading || !samplingAllowed() && !serviceAccountingDemand) return;
        if (!samplingAllowed()) {
            const now = nowMs();
            const minute = Math.floor(now / MINUTE_MS);
            const delay = serviceAccountingMinute === minute ? (minute + 1) * MINUTE_MS - now : 0;
            timer = setTimeoutFn(() => { timer = null; void sample(); }, delay);
            timer.unref?.();
            return;
        }
        const monotonicNow = monotonicMs();
        const interval = cadence();
        let due = lastReadStartedAt === null ? monotonicNow : lastReadStartedAt + interval;
        if (lastReadStartedAt !== null && !helperFailing() && !usesViewerInterval()) {
            // Wall-clock aligned and measured from the last read, so a read overrunning a boundary cannot
            // skip the next one. The prior read's own interval lets a departing viewer's sample settle.
            const boundaryDelay = (Math.floor(lastReadSampledAt / interval) + 1) * interval - nowMs();
            due = Math.min(lastReadStartedAt + lastReadIntervalMs, monotonicNow + Math.min(interval, Math.max(0, boundaryDelay)));
        }
        timer = setTimeoutFn(() => {
            timer = null;
            // Preserve arbitrarily long selected intervals across Node's signed-32 timer chunks.
            if (monotonicMs() < due) schedule();
            else void sample();
        }, Math.min(2_147_483_647, Math.max(0, due - monotonicNow)));
        timer.unref?.();
    }

    function minuteRecord(t: number, counters: MachineVitalsMinuteCountersV1): MachineVitalsMinuteRecordV1 {
        const validMinute = boundaryAt === t - MINUTE_MS;
        const cpuReading: Record<string, number> = counters.containerCpu
            ? { [`usage:${counters.containerCpu.effectiveCores}`]: counters.containerCpu.usageUsec }
            : counters.cpu ? { busy: counters.cpu.busy, total: counters.cpu.total } : {};
        const cpuDelta = cpuCounterDelta({ monotonicMs: counters.monotonicMs, counters: cpuReading }, MINUTE_MS);
        let networkDelta = null;
        if (counters.network === null) {
            networkCounterDelta = createCounterRateReader();
        } else {
            networkDelta = networkCounterDelta({ monotonicMs: counters.monotonicMs, counters: counters.network }, MINUTE_MS);
        }
        let cpu: number | null = null;
        let rx: number | null = null;
        let tx: number | null = null;
        let observedNetworkBytes: MachineVitalsMinuteRecordV1['observedNetworkBytes'];
        if (validMinute) {
            if (cpuDelta && counters.containerCpu && counters.containerCpu.effectiveCores > 0) {
                cpu = Math.min(100, cpuDelta.deltas[`usage:${counters.containerCpu.effectiveCores}`]
                    / (cpuDelta.elapsedMs * 1000 * counters.containerCpu.effectiveCores) * 100);
            } else if (cpuDelta && counters.cpu && cpuDelta.deltas.total > 0) {
                cpu = Math.min(100, cpuDelta.deltas.busy / cpuDelta.deltas.total * 100);
            }
            if (networkDelta) {
                // History stores a minute's rate in byte units. A late boundary's
                // actual counter span must not become an inflated per-minute rate.
                observedNetworkBytes = { rx: 0, tx: 0 };
                for (const [key, bytes] of Object.entries(networkDelta.deltas)) {
                    if (key.endsWith(':rx')) observedNetworkBytes.rx += bytes;
                    else observedNetworkBytes.tx += bytes;
                }
                rx = observedNetworkBytes.rx * MINUTE_MS / networkDelta.elapsedMs;
                tx = observedNetworkBytes.tx * MINUTE_MS / networkDelta.elapsedMs;
            }
        }
        boundaryAt = t;
        const memories = bucket.flatMap((point) => point.memory.reported ? [point.memory] : []);
        const cpus = bucket.flatMap((point) => point.cpu.reported && point.cpu.busyPct !== null ? [point.cpu.busyPct] : []);
        const pressure = ['not_reported', 'calm', 'elevated', 'critical'] as const;
        const lvl = memories.reduce<MachineVitalsMinuteRecordV1['lvl']>((level, memory) =>
            pressure.indexOf(effectiveMachineMemoryPressureV1(memory)) > pressure.indexOf(level)
                ? effectiveMachineMemoryPressureV1(memory) : level, 'not_reported');
        const swaps = memories.flatMap((memory) => memory.swap ? [memory.swap.usedBytes] : []);
        return {
            t, cpu, cpuMax: cpus.length || cpu !== null ? Math.max(...cpus, cpu ?? 0) : null,
            mem: memories.length ? memories.reduce((sum, memory) => sum + memory.usedBytes, 0) / memories.length : null,
            memMax: memories.length ? Math.max(...memories.map((memory) => memory.usedBytes)) : null,
            lvl, swp: swaps.length ? Math.max(...swaps) : null, rx, tx,
            ...(observedNetworkBytes ? { observedNetworkBytes } : {}),
        };
    }

    async function readServiceAccounting(sampledAt: number, automaticOnly: boolean) {
        if (!input.readServiceUsage) return undefined;
        const minute = Math.floor(sampledAt / MINUTE_MS);
        if (automaticOnly && (!serviceAccountingDemand || minute === serviceAccountingMinute)) return undefined;
        serviceAccountingMinute = minute;
        try { return automaticOnly ? await input.readServiceUsage(true) : await input.readServiceUsage(); }
        catch (error) { onError(error); return undefined; }
    }

    function sample(): Promise<void> {
        if (reading) return reading;
        if (!samplingAllowed() && !serviceAccountingDemand) return Promise.resolve();
        const run = async () => {
            const sampledAt = nowMs();
            if (!samplingAllowed()) {
                await readServiceAccounting(sampledAt, true);
                return;
            }
            const monotonicAt = monotonicMs();
            // A read within one viewer interval of the viewer leaving (a watch re-arm) is still that
            // viewer's read; a later read settles at the slow cadence once they are really gone.
            const insideViewerRearm = viewerDepartedAt !== null && monotonicAt < viewerDepartedAt + lastReadIntervalMs;
            lastReadStartedAt = monotonicAt;
            const sampledMinute = Math.floor(sampledAt / MINUTE_MS);
            const observedBoundary = lastBucketMinute === null ? sampledAt % MINUTE_MS === 0 ? sampledAt : undefined
                : sampledMinute > lastBucketMinute ? sampledMinute * MINUTE_MS : undefined;
            const intervalMs = insideViewerRearm ? lastReadIntervalMs : cadence();
            lastReadSampledAt = sampledAt;
            lastReadIntervalMs = intervalMs;
            let result: MachineVitalsReaderResult;
            try {
                const policy = readPolicy();
                // Whole-disk scans consume AC for worker sizing as well as scheduled
                // admission. Maintenance remains the sole owner of due times.
                const power = overviews > 0 || policy?.guard.keepAwake === 'on_power'
                    || policy?.storage.wholeDiskEnabled === true;
                result = await input.readers.read({ sampledAt, monotonicMs: monotonicAt, intervalMs, overview: overviews > 0,
                    power, overviewExtras: overviews > 0, includeInotify: inotifyViewers > 0 });
            } catch (error) {
                onError(error);
                result = { state: 'unavailable', reason: 'reader_failed' };
            }
            // An already-started OS call cannot be recalled, but Off publishes/writes nothing from it.
            if (!samplingAllowed()) {
                await readServiceAccounting(sampledAt, true);
                return;
            }
            if (result.state === 'unavailable') {
                capacityBaselineAt = monotonicAt;
                capacityAverage = undefined;
                await readServiceAccounting(sampledAt, true);
                changeState(result);
                if (observedBoundary !== undefined) {
                    bucket = [];
                    lastBucketMinute = observedBoundary / MINUTE_MS;
                    cpuCounterDelta = createCounterRateReader();
                    networkCounterDelta = createCounterRateReader();
                    boundaryAt = null;
                }
                return;
            }
            changeState({ state: 'reporting' });
            // A census begun for a departing viewer must not publish after the last viewer closes.
            const point = inotifyViewers > 0 ? result.sample : omitMachineVitalsInotify(result.sample);
            const firstReading = lastBucketMinute === null;
            latest = point;
            // The reader re-observes static facts on every tick; only changed host facts get a new identity.
            if (!isDeepStrictEqual(host, result.host)) host = result.host;
            ring.push({ sample: point, monotonicAt });
            while (ring.length && ring[0].monotonicAt <= monotonicAt - HOUR_MS) ring.shift();
            capacityBaselineAt ??= monotonicAt;
            capacityAverage = undefined;
            minutePending = observedBoundary !== undefined && !firstReading;
            for (const listener of liveListeners) {
                try { listener(point); } catch (error) { onError(error); }
            }
            const currentMinute = Math.floor((observedBoundary ?? sampledAt) / MINUTE_MS);
            if (lastBucketMinute !== null && currentMinute > lastBucketMinute + 1) bucket = [];
            let minute: MachineVitalsMinuteRecordV1 | undefined;
            const isBoundary = observedBoundary !== undefined;
            if (isBoundary && firstReading) {
                // The first boundary establishes the baseline; it cannot report a preceding minute.
                minuteRecord(observedBoundary, result.minuteCounters);
            } else {
                bucket.push(point);
                if (isBoundary) {
                    const record = minuteRecord(observedBoundary, result.minuteCounters);
                    const services = await readServiceAccounting(observedBoundary, false);
                    if (services) record.services = [...services];
                    if (!samplingAllowed()) return;
                    try {
                        if (await input.historyStore.append(record)) minute = record;
                    } catch (error) {
                        onError(error);
                        minute = record;
                    }
                    bucket = [];
                }
            }
            lastBucketMinute = currentMinute;
            await readServiceAccounting(sampledAt, true);
            const event = { sample: point, ...(minute ? { minute } : {}) };
            for (const listener of listeners) {
                if (listener.phase === 'sample') listener.notify(event);
            }
        };
        reading = run().catch(onError).finally(() => {
            reading = null;
            minutePending = false;
            try {
                if (samplingAllowed()) {
                    for (const listener of listeners) {
                        if (listener.phase === 'settled') listener.notify();
                    }
                    input.onTick?.();
                }
            } catch (error) { onError(error); }
            schedule();
        });
        return reading;
    }

    function demand(view: 'summary' | 'live' | 'overview' | 'overview_details' | 'service_list' | 'placement_recovery', cursor?: number): (rearming?: boolean) => void {
        const wasSampling = samplingAllowed();
        // Preserve the parked watch's observations through transport settlement,
        // but restart accounting if the cursor is unrelated or a minute was missed.
        if (!wasSampling && (cursor === undefined || cursor !== latest?.sampledAt && cursor !== lastReadSampledAt
            || lastReadStartedAt !== null && monotonicMs() - lastReadStartedAt > MINUTE_MS)) resetAccounting();
        function adjustDemand(by: 1 | -1) {
            if (view === 'live') lives += by;
            else if (view === 'summary') summaries += by;
            else if (view === 'service_list') serviceLists += by;
            else if (view === 'placement_recovery') placementRecoveries += by;
            else {
                overviews += by;
                if (view === 'overview_details') inotifyViewers += by;
            }
        }
        adjustDemand(1);
        if (hasViewers()) viewerDepartedAt = null;
        if (samplingAllowed() !== wasSampling) monitoringChanged();
        else schedule();
        let released = false;
        return (rearming = false) => {
            if (released) return;
            released = true;
            const wasSampling = samplingAllowed();
            const hadViewer = hasViewers();
            adjustDemand(-1);
            if (hadViewer && !hasViewers()) viewerDepartedAt = monotonicMs();
            if (wasSampling && !samplingAllowed() && !rearming) resetAccounting();
            publishSampling();
            schedule();
        };
    }

    function resetAccounting(): void {
        capacityBaselineAt = null;
        capacityAverage = undefined;
        lastReadStartedAt = null;
        boundaryAt = null;
        lastBucketMinute = null;
        bucket = [];
        cpuCounterDelta = createCounterRateReader();
        networkCounterDelta = createCounterRateReader();
    }

    function monitoringChanged(): void {
        if (!samplingAllowed()) resetAccounting();
        publishSampling();
        schedule();
    }

    return {
        start: (): Promise<void> => {
            if (running) return reading ?? Promise.resolve();
            running = true;
            releaseMonitoring = input.subscribeMonitoring?.(monitoringChanged) ?? null;
            publishSampling();
            return sample();
        },
        stop: async (): Promise<void> => {
            running = false;
            publishSampling();
            if (timer) clearTimeoutFn(timer);
            timer = null;
            releaseMonitoring?.();
            releaseMonitoring = null;
            await reading;
            capacityBaselineAt = null;
            capacityAverage = undefined;
        },
        latest: (): MachineVitalsSampleV1 | null => latest,
        observation: () => lastReadStartedAt === null ? null : { sampledAt: lastReadSampledAt, intervalMs: lastReadIntervalMs },
        host: (): MachineVitalsHostFactsV1 | null => host,
        state: (): MachineVitalsSamplerState => currentState,
        isSampling,
        isMonitoringOff,
        readPlacementCapacity,
        subscribePlacementRecovery(listener) {
            liveListeners.add(listener);
            const release = demand('placement_recovery');
            return () => {
                liveListeners.delete(listener);
                release();
            };
        },
        setServiceAccountingDemand(needed) {
            if (serviceAccountingDemand === needed) return;
            serviceAccountingDemand = needed;
            schedule();
        },
        subscribeSampling(listener) {
            samplingListeners.add(listener);
            return () => { samplingListeners.delete(listener); };
        },
        subscribeLive(listener) {
            liveListeners.add(listener);
            return () => { liveListeners.delete(listener); };
        },
        subscribe(...args: [notify: (event: SampleEvent) => void] | [notify: () => void, phase: 'settled']) {
            const subscription: SamplerSubscription = args.length === 2 ? { phase: args[1], notify: args[0] } : { phase: 'sample', notify: args[0] };
            listeners.add(subscription);
            return () => { listeners.delete(subscription); };
        },
        demand,
        demandOverview: includeInotify => demand(includeInotify ? 'overview_details' : 'overview'),
        demandWatch: demand,
        minuteStored: async () => { if (minutePending) await reading; },
        hasMinutes: () => input.historyStore.hasMinutes(),
        minutes: (sinceMs: number) => input.historyStore.minutes(sinceMs),
        deliveryIntervalMs: selectedInterval,
        samplesSince: (cursor: number, view?: MachineVitalsWatchView): readonly MachineVitalsSampleV1[] => {
            // A retained cursor identifies a position in observation order even after a wall-clock step.
            let after = ring.length;
            while (after > 0 && ring[after - 1].sample.sampledAt !== cursor) after--;
            const points = after > 0 ? ring.slice(after) : ring.filter(point => point.sample.sampledAt > cursor);
            if (view === undefined) return points.map(point => point.sample);
            const interval = selectedInterval();
            // A missing recent cursor can be the first watch's request baseline.
            const agedOut = after === 0 && cursor > 0 && latest !== null && latest.sampledAt - cursor >= HOUR_MS;
            let previous = after > 0 ? ring[after - 1].monotonicAt : null;
            return points.filter((point) => {
                if (previous === null) {
                    if (agedOut && point.sample.sampledAt - cursor < interval) return false;
                } else if (point.monotonicAt - previous < interval) return false;
                previous = point.monotonicAt;
                return true;
            }).map(point => point.sample);
        },
        history: (range: MachineVitalsHistoryV1['range'], serviceId?: string, replica?: number) => {
            const now = nowMs();
            const livePoints: MachineVitalsHistoryPointV1[] = range === '1h' ? ring.map(({ sample: point }) => ({
                t: point.sampledAt, cpu: point.cpu.reported ? point.cpu.busyPct : null,
                cpuMax: point.cpu.reported ? point.cpu.busyPct : null,
                mem: point.memory.reported ? point.memory.usedBytes : null,
                memMax: point.memory.reported ? point.memory.usedBytes : null,
                lvl: point.memory.reported ? point.memory.pressure.level : 'not_reported',
                swp: point.memory.reported && point.memory.swap ? point.memory.swap.usedBytes : null,
                rx: point.network.reported && point.network.rxBps !== null ? point.network.rxBps * point.intervalMs / 1000 : null,
                tx: point.network.reported && point.network.txBps !== null ? point.network.txBps * point.intervalMs / 1000 : null,
                ...(point.network.reported && point.network.rxBps !== null ? { rxObservedMs: point.intervalMs } : {}),
                ...(point.network.reported && point.network.txBps !== null ? { txObservedMs: point.intervalMs } : {}),
            })) : [];
            const { start } = machineVitalsHistoryWindow(range, now);
            // Today totals can need records preceding the selected range.
            const todayStart = Math.floor(now / (24 * HOUR_MS)) * 24 * HOUR_MS;
            return downsampleMachineVitalsHistory({ records: input.historyStore.minutes(Math.min(start, todayStart)), range, now, livePoints, serviceId, replica });
        },
    };
}
