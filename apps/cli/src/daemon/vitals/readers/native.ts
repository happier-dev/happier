import { cpus, freemem, loadavg, uptime } from 'node:os';
import { readdir } from 'node:fs/promises';
import type { MachineVitalsHostFactsV1, MachineVitalsSampleV1 } from '@happier-dev/protocol/machines/vitals/machineVitalsSampleV1';
import { createProcessCustodySamplingInvoker, resolveProcessCustodySupportExecutable, type ProcessCustodyExecFile } from '@/subprocess/supervision/processCustody';
import { createCounterRateReader } from './counterRates';
import { NativePlatformPowerSchema, NativePlatformVolumesSchema, type NativeVitalsSample } from './nativeSample';
import { resolvePrimaryDiskTotalBytes } from './primaryDiskTotal';
import { resolveDataFolderVolumeId } from './dataFolderVolume';
import type { MachinePlatformFactsReader, MachineVitalsReader } from './types';

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCounter(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isValidLimit(value: unknown): boolean {
    if (!isPlainRecord(value)) return false;
    let count = 0;
    for (const key in value) {
        if (key !== 'used' && key !== 'max') return false;
        count += 1;
    }
    return count === 2 && isCounter(value.used) && isCounter(value.max);
}

function isValidPower(value: unknown): boolean {
    if (!isPlainRecord(value)) return false;
    let count = 0;
    for (const key in value) {
        if (key !== 'onAC') return false;
        count += 1;
    }
    return count === 1 && typeof value.onAC === 'boolean';
}

function isValidCompositionPart(value: unknown): boolean {
    if (!isPlainRecord(value)) return false;
    let count = 0;
    for (const key in value) {
        if (key !== 'kind' && key !== 'bytes') return false;
        count += 1;
    }
    if (count !== 2 || !isCounter(value.bytes)) return false;
    switch (value.kind) {
        case 'apps':
        case 'wired':
        case 'compressed':
        case 'kernel':
        case 'system':
        case 'cached_files':
            return true;
        default:
            return false;
    }
}

function isValidVolume(value: unknown): boolean {
    if (!isPlainRecord(value)) return false;
    for (const key in value) {
        switch (key) {
            case 'id':
            case 'label':
            case 'mount':
            case 'totalBytes':
            case 'availableBytes':
            case 'apfsContainerId':
            case 'inodesExhausted':
                break;
            default:
                return false;
        }
    }
    if (typeof value.id !== 'string' || typeof value.label !== 'string' || typeof value.mount !== 'string') return false;
    if (!isCounter(value.totalBytes) || !isCounter(value.availableBytes)) return false;
    if (value.apfsContainerId !== undefined && typeof value.apfsContainerId !== 'string') return false;
    if (value.inodesExhausted !== undefined && typeof value.inodesExhausted !== 'boolean') return false;
    return true;
}

function isValidInterface(value: unknown): boolean {
    if (!isPlainRecord(value)) return false;
    let count = 0;
    for (const key in value) {
        switch (key) {
            case 'id':
            case 'name':
            case 'rxBytes':
            case 'txBytes':
            case 'included':
                count += 1;
                break;
            default:
                return false;
        }
    }
    return count === 5
        && typeof value.id === 'string'
        && typeof value.name === 'string'
        && isCounter(value.rxBytes)
        && isCounter(value.txBytes)
        && typeof value.included === 'boolean';
}

function isValidSwap(value: unknown): boolean {
    if (!isPlainRecord(value)) return false;
    for (const key in value) {
        switch (key) {
            case 'kind':
            case 'totalBytes':
            case 'usedBytes':
            case 'in':
            case 'out':
                break;
            default:
                return false;
        }
    }
    if (value.kind !== 'swap' && value.kind !== 'page_file') return false;
    if (!isCounter(value.totalBytes) || !isCounter(value.usedBytes)) return false;
    if (value.in !== undefined && !isCounter(value.in)) return false;
    if (value.out !== undefined && !isCounter(value.out)) return false;
    return true;
}

function isValidMemory(value: unknown): boolean {
    if (!isPlainRecord(value)) return false;
    for (const key in value) {
        switch (key) {
            case 'totalBytes':
            case 'availableBytes':
            case 'pressureLevel':
            case 'pressureSource':
            case 'lowMemorySignal':
            case 'swap':
            case 'composition':
                break;
            default:
                return false;
        }
    }
    if (!isCounter(value.totalBytes)) return false;
    if (value.availableBytes !== undefined && !isCounter(value.availableBytes)) return false;
    switch (value.pressureLevel) {
        case 'calm':
        case 'elevated':
        case 'critical':
        case 'not_reported':
            break;
        default:
            return false;
    }
    if (value.pressureSource !== 'kernel_level' && value.pressureSource !== 'none') return false;
    if (value.lowMemorySignal !== undefined && typeof value.lowMemorySignal !== 'boolean') return false;
    if (value.swap !== undefined && !isValidSwap(value.swap)) return false;
    if (value.composition !== undefined) {
        if (!Array.isArray(value.composition)) return false;
        for (let i = 0; i < value.composition.length; i += 1) {
            if (!isValidCompositionPart(value.composition[i])) return false;
        }
    }
    return true;
}

function isValidLimits(value: unknown): boolean {
    if (!isPlainRecord(value)) return false;
    for (const key in value) {
        if (key !== 'files' && key !== 'processes' && key !== 'daemonFiles') return false;
    }
    if (value.files !== undefined && !isValidLimit(value.files)) return false;
    if (value.processes !== undefined && !isValidLimit(value.processes)) return false;
    if (value.daemonFiles !== undefined && !isValidLimit(value.daemonFiles)) return false;
    return true;
}

function isValidBattery(value: unknown): boolean {
    if (!isPlainRecord(value)) return false;
    for (const key in value) {
        if (key !== 'pct' && key !== 'state' && key !== 'onAC' && key !== 'minutesToEmpty') return false;
    }
    if (typeof value.pct !== 'number' || !Number.isFinite(value.pct) || value.pct < 0 || value.pct > 100) return false;
    if (value.state !== 'charging' && value.state !== 'discharging' && value.state !== 'full') return false;
    if (typeof value.onAC !== 'boolean') return false;
    if (value.minutesToEmpty !== undefined && !isCounter(value.minutesToEmpty)) return false;
    return true;
}

/** Strict structural boundary validator matching NativeVitalsSampleSchema without per-tick Zod cloning. */
function parseNativeVitalsSampleEnvelope(value: unknown): NativeVitalsSample | null {
    if (!isPlainRecord(value)) return null;
    let rootKeys = 0;
    for (const key in value) {
        if (key !== 'v' && key !== 't' && key !== 'sample') return null;
        rootKeys += 1;
    }
    if (rootKeys !== 3 || value.v !== 1 || value.t !== 'vitals-sample') return null;
    const sample = value.sample;
    if (!isPlainRecord(sample)) return null;
    for (const key in sample) {
        switch (key) {
            case 'cpu':
            case 'clusters':
            case 'memory':
            case 'volumes':
            case 'interfaces':
            case 'performanceCores':
            case 'efficiencyCores':
            case 'daemonFileSoftLimit':
            case 'limits':
            case 'power':
            case 'battery':
                break;
            default:
                return null;
        }
    }
    if (!isValidMemory(sample.memory)) return null;
    if (!Array.isArray(sample.volumes)) return null;
    for (let i = 0; i < sample.volumes.length; i += 1) {
        if (!isValidVolume(sample.volumes[i])) return null;
    }
    if (!Array.isArray(sample.interfaces)) return null;
    for (let i = 0; i < sample.interfaces.length; i += 1) {
        if (!isValidInterface(sample.interfaces[i])) return null;
    }
    if (sample.cpu !== undefined) {
        if (!Array.isArray(sample.cpu)) return null;
        for (let i = 0; i < sample.cpu.length; i += 1) {
            const core = sample.cpu[i];
            if (!isPlainRecord(core)) return null;
            let coreKeys = 0;
            for (const key in core) {
                if (key !== 'user' && key !== 'system' && key !== 'idle') return null;
                coreKeys += 1;
            }
            if (coreKeys !== 3 || !isCounter(core.user) || !isCounter(core.system) || !isCounter(core.idle)) return null;
        }
    }
    if (sample.clusters !== undefined) {
        if (!Array.isArray(sample.clusters)) return null;
        for (let i = 0; i < sample.clusters.length; i += 1) {
            const cluster = sample.clusters[i];
            if (cluster !== 'p' && cluster !== 'e') return null;
        }
    }
    if (sample.performanceCores !== undefined && !isCounter(sample.performanceCores)) return null;
    if (sample.efficiencyCores !== undefined && !isCounter(sample.efficiencyCores)) return null;
    if (sample.daemonFileSoftLimit !== undefined && !isCounter(sample.daemonFileSoftLimit)) return null;
    if (sample.limits !== undefined && !isValidLimits(sample.limits)) return null;
    if (sample.power !== undefined && !isValidPower(sample.power)) return null;
    if (sample.battery !== undefined && !isValidBattery(sample.battery)) return null;
    return sample as unknown as NativeVitalsSample;
}

function pct(part: number, total: number): number | null {
    return total > 0 ? Math.round(Math.min(100, Math.max(0, part / total * 100)) * 10) / 10 : null;
}

export interface NativeMachineVitalsReaderOptions {
    dataPath?: string;
    signal?: AbortSignal;
    executablePath?: string | null;
    execFile?: ProcessCustodyExecFile;
    readCpuTimes?: () => NonNullable<NativeVitalsSample['cpu']>;
    readLoadAverage?: () => number[];
    readUptime?: () => number;
}
export function createNativeMachineVitalsReader(platform: 'darwin' | 'win32', options: NativeMachineVitalsReaderOptions = {}): MachineVitalsReader & MachinePlatformFactsReader {
    const invoke = createProcessCustodySamplingInvoker({ execFile: options.execFile,
        resolveExecutable: () => options.executablePath === undefined ? resolveProcessCustodySupportExecutable(platform) : options.executablePath });
    const cpuDelta = createCounterRateReader();
    const networkDelta = createCounterRateReader();
    const excludedNetworkDelta = createCounterRateReader();
    const swapDelta = createCounterRateReader();
    let host: MachineVitalsHostFactsV1 | undefined;
    const diskSample = async (volumes: Extract<MachineVitalsSampleV1['disk'], { reported: true }>['volumes']): Promise<MachineVitalsSampleV1['disk']> => {
        const homeVolumeId = await resolveDataFolderVolumeId({ platform, dataPath: options.dataPath, volumes });
        return { reported: true, volumes, ...(homeVolumeId ? { homeVolumeId } : {}) };
    };
    const readFact = async (fact: 'volumes' | 'power'): Promise<unknown> => {
        const outcome = await invoke({ command: 'platform-facts', sampledAt: Date.now(), args: [fact], signal: options.signal });
        if (outcome.state !== 'ready') return null;
        try { return JSON.parse(outcome.stdout); } catch { return null; }
    };
    return {
        async readDisk() {
            const result = NativePlatformVolumesSchema.safeParse(await readFact('volumes'));
            return result.success ? await diskSample(result.data.volumes) : { reported: false, reason: 'unavailable' };
        },
        async readOnAC() {
            const result = NativePlatformPowerSchema.safeParse(await readFact('power'));
            return result.success ? result.data.power?.onAC ?? null : null;
        },
        read: async (input) => {
        const outcome = await invoke({ command: 'vitals-sample', sampledAt: input.sampledAt, args: input.overviewExtras ? ['--extras'] : [], signal: options.signal });
        if (outcome.state !== 'ready') return outcome;
        let parsedJson: unknown;
        try { parsedJson = JSON.parse(outcome.stdout); } catch { return { state: 'unavailable', reason: 'reader_failed' }; }
        const raw = parseNativeVitalsSampleEnvelope(parsedJson);
        if (!raw) return { state: 'unavailable', reason: 'reader_failed' };
        // Share Lume's OS free-memory owner. Darwin's memorystatus percentage
        // includes active pages for pressure accounting, not allocation headroom.
        const availableBytes = platform === 'darwin' ? freemem() : raw.memory.availableBytes;
        if (availableBytes === undefined || availableBytes > raw.memory.totalBytes || raw.memory.totalBytes === 0) return { state: 'unavailable', reason: 'reader_failed' };
        const cpu = platform === 'darwin' ? (options.readCpuTimes ?? (() => cpus().map(({ times }) => ({ user: times.user + times.nice, system: times.sys + times.irq, idle: times.idle }))))() : raw.cpu;
        if (!cpu?.length) return { state: 'unavailable', reason: 'reader_failed' };

        const cpuCounters: Record<string, number> = {};
        let cpuTotal = 0;
        let cpuBusy = 0;
        for (let i = 0; i < cpu.length; i += 1) {
            const core = cpu[i]!;
            const base = i * 3;
            cpuCounters[base] = core.user;
            cpuCounters[base + 1] = core.system;
            cpuCounters[base + 2] = core.idle;
            const busy = core.user + core.system;
            cpuBusy += busy;
            cpuTotal += busy + core.idle;
        }
        const delta = cpuDelta({ monotonicMs: input.monotonicMs, counters: cpuCounters }, input.intervalMs);
        let userDelta = 0;
        let systemDelta = 0;
        let totalDelta = 0;
        const perCore: Array<number | null> = new Array(cpu.length);
        if (delta) {
            const deltas = delta.deltas;
            for (let i = 0; i < cpu.length; i += 1) {
                const base = i * 3;
                const du = deltas[base]!;
                const ds = deltas[base + 1]!;
                const di = deltas[base + 2]!;
                const dt = du + ds + di;
                userDelta += du;
                systemDelta += ds;
                totalDelta += dt;
                perCore[i] = pct(du + ds, dt);
            }
        } else {
            perCore.fill(null);
        }

        const interfaces = raw.interfaces.length > 1
            ? raw.interfaces.slice().sort((a, b) => a.id.localeCompare(b.id))
            : raw.interfaces;
        const includedCounters: Record<string, number> = {};
        const excludedCounters: Record<string, number> = {};
        const includedInterfaceIds: string[] = [];
        let rxBytes = 0;
        let txBytes = 0;
        for (let i = 0; i < interfaces.length; i += 1) {
            const iface = interfaces[i]!;
            if (iface.included) {
                includedCounters[`${iface.id}:rx`] = iface.rxBytes;
                includedCounters[`${iface.id}:tx`] = iface.txBytes;
                includedInterfaceIds.push(iface.id);
                rxBytes += iface.rxBytes;
                txBytes += iface.txBytes;
            } else {
                excludedCounters[`${iface.id}:rx`] = iface.rxBytes;
                excludedCounters[`${iface.id}:tx`] = iface.txBytes;
            }
        }
        const nd = networkDelta({ monotonicMs: input.monotonicMs, counters: includedCounters }, input.intervalMs);
        const excludedDelta = excludedNetworkDelta({ monotonicMs: input.monotonicMs, counters: excludedCounters }, input.intervalMs);
        const networkInterfaces = new Array<{ id: string; label: string; included: boolean; rxBps: number | null; txBps: number | null }>(interfaces.length);
        let rxBpsTotal = 0;
        let txBpsTotal = 0;
        let busiestLabel: string | undefined;
        let busiestRate = -Infinity;
        for (let i = 0; i < interfaces.length; i += 1) {
            const iface = interfaces[i]!;
            const activeDelta = iface.included ? nd : excludedDelta;
            const rxBps = activeDelta ? activeDelta.deltas[`${iface.id}:rx`]! * 1000 / activeDelta.elapsedMs : null;
            const txBps = activeDelta ? activeDelta.deltas[`${iface.id}:tx`]! * 1000 / activeDelta.elapsedMs : null;
            networkInterfaces[i] = { id: iface.id, label: iface.name, included: iface.included, rxBps, txBps };
            if (iface.included && nd) {
                const rx = rxBps ?? 0;
                const tx = txBps ?? 0;
                rxBpsTotal += rx;
                txBpsTotal += tx;
                const combined = rx + tx;
                if (combined > busiestRate) {
                    busiestRate = combined;
                    busiestLabel = iface.name;
                }
            }
        }

        const swap = raw.memory.swap;
        const sd = swap?.in !== undefined && swap.out !== undefined ? swapDelta({ monotonicMs: input.monotonicMs, counters: { in: swap.in, out: swap.out } }, input.intervalMs) : null;
        const load = platform === 'darwin' ? (options.readLoadAverage ?? loadavg)().map((value) => value / cpu.length) : undefined;
        const sample: MachineVitalsSampleV1 = {
            v: 1, sampledAt: input.sampledAt, intervalMs: input.intervalMs,
            cpu: { reported: true, busyPct: delta ? pct(userDelta + systemDelta, totalDelta) : null, perCore,
                userPct: delta ? pct(userDelta, totalDelta) : null, systemPct: delta ? pct(systemDelta, totalDelta) : null,
                ...(raw.clusters?.length === cpu.length ? { clusters: raw.clusters } : {}), ...(load ? { load1: load[0], load5: load[1], load15: load[2] } : {}) },
            memory: { reported: true, totalBytes: raw.memory.totalBytes, availableBytes, usedBytes: raw.memory.totalBytes - availableBytes,
                pressure: { level: raw.memory.pressureLevel, source: raw.memory.pressureSource },
                ...(raw.memory.lowMemorySignal !== undefined ? { lowMemorySignal: raw.memory.lowMemorySignal } : {}),
                ...(swap ? { swap: { kind: swap.kind, totalBytes: swap.totalBytes, usedBytes: swap.usedBytes, swapping: sd ? (sd.deltas.in! > 0 || sd.deltas.out! > 0) : false },
                    ...(swap.kind === 'page_file' ? { commitUsedBytes: swap.usedBytes, commitLimitBytes: swap.totalBytes } : {}) } : {}),
                ...(raw.memory.composition ? { composition: raw.memory.composition } : {}) },
            disk: await diskSample(raw.volumes),
            network: { reported: true, rxBps: nd ? rxBpsTotal : null, txBps: nd ? txBpsTotal : null,
                interfaces: networkInterfaces, ...(busiestLabel !== undefined ? { label: busiestLabel } : {}) },
            ...(raw.limits ? { limits: raw.limits } : {}),
            ...(raw.power ? { power: raw.power } : {}),
            ...(input.overviewExtras && raw.battery ? { battery: raw.battery } : {}),
        };
        if (platform === 'darwin' && raw.daemonFileSoftLimit !== undefined) {
            try {
                const descriptors = await readdir('/dev/fd');
                sample.limits = { ...sample.limits, daemonFiles: { used: descriptors.length, max: raw.daemonFileSoftLimit } };
            } catch { /* Unavailable descriptor enumeration remains absent. */ }
        }
        const diskTotalBytes = resolvePrimaryDiskTotalBytes(sample.disk);
        host ??= { logicalCores: cpu.length, memoryTotalBytes: raw.memory.totalBytes,
            ...(diskTotalBytes !== undefined ? { diskTotalBytes } : {}),
            bootedAt: Math.max(0, Math.floor((input.sampledAt - (options.readUptime ?? uptime)() * 1000) / 1000) * 1000),
            ...(raw.performanceCores !== undefined ? { performanceCores: raw.performanceCores } : {}), ...(raw.efficiencyCores !== undefined ? { efficiencyCores: raw.efficiencyCores } : {}) };
        return { state: 'reporting', sample, host, minuteCounters: { monotonicMs: input.monotonicMs, cpu: { busy: cpuBusy, total: cpuTotal },
            network: { interfaceIds: includedInterfaceIds, rxBytes, txBytes }, ...(swap?.in !== undefined && swap.out !== undefined ? { swap: { in: swap.in, out: swap.out } } : {}) } };
    } };
}
