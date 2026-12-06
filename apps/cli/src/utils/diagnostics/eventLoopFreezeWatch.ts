import { monitorEventLoopDelay, performance, type IntervalHistogram } from 'node:perf_hooks';
import { clearInterval, setInterval } from 'node:timers';

type ProcessRole = 'daemon' | 'session-host';
type Freeze = Readonly<{
    processRole: ProcessRole;
    operation: string;
    operations: readonly string[];
    maxDelayMs: number;
    sampleStartedAtMs: number;
}>;

const sampleResolutionMs = 20;
const reportIntervalMs = 1_000;
// 200 ms is four 50 ms UI dispatch windows. A stall this long blocks every
// unrelated RPC in the process, regardless of that RPC's own latency budget.
const freezeThresholdMs = 200;

type OperationContext = {
    active: Map<string, number>;
    recentlyCompleted: Set<string>;
    peakSyncDelayMs: number;
    arm: () => void;
};

let context: OperationContext | undefined;

export function startEventLoopFreezeWatch(
    processRole: ProcessRole,
    warn: (fields: Freeze) => void,
    options?: Readonly<{ readActiveOperations?: () => readonly string[]; onSample?: () => void }>,
): () => void {
    if (context) throw new Error('An event-loop freeze watch already owns this process');
    let histogram: IntervalHistogram | undefined;
    let interval: ReturnType<typeof setInterval> | undefined;
    let sampleStartedAtMs = 0;

    const disarm = () => {
        if (interval !== undefined) {
            clearInterval(interval);
            interval = undefined;
        }
        histogram?.disable();
    };

    const flushSample = () => {
        const histogramMaxMs = histogram ? Math.round(histogram.max / 1e6) : 0;
        const maxDelayMs = Math.max(histogramMaxMs, operations.peakSyncDelayMs);
        operations.peakSyncDelayMs = 0;
        const sampleStart = sampleStartedAtMs;
        sampleStartedAtMs = Date.now();
        histogram?.reset();
        options?.onSample?.();
        const completed = operations.recentlyCompleted;
        operations.recentlyCompleted = new Set();
        if (maxDelayMs >= freezeThresholdMs) {
            // These names describe work overlapping the sample. Several can be waiting on I/O.
            const observed = [...new Set([...completed, ...operations.active.keys(), ...(options?.readActiveOperations?.() ?? [])])];
            warn({ processRole, operation: observed[0] ?? processRole, operations: observed, maxDelayMs, sampleStartedAtMs: sampleStart });
        }
        if (operations.active.size === 0 && operations.recentlyCompleted.size === 0) {
            disarm();
        }
    };

    const arm = () => {
        if (interval !== undefined) return;
        histogram ??= monitorEventLoopDelay({ resolution: sampleResolutionMs });
        histogram.reset();
        histogram.enable();
        sampleStartedAtMs = Date.now();
        interval = setInterval(flushSample, reportIntervalMs);
        // The test program can also see numeric platform timer declarations.
        const intervalHandle: unknown = interval;
        if (typeof intervalHandle === 'object' && intervalHandle !== null
            && 'unref' in intervalHandle && typeof intervalHandle.unref === 'function') {
            intervalHandle.unref();
        }
    };

    const operations: OperationContext = {
        active: new Map(),
        recentlyCompleted: new Set(),
        peakSyncDelayMs: 0,
        arm,
    };
    context = operations;

    return () => {
        disarm();
        if (context === operations) context = undefined;
    };
}

export async function observeEventLoopOperation<T>(operation: string, run: () => Promise<T>): Promise<T> {
    const operations = context;
    if (!operations) return run();
    operations.active.set(operation, (operations.active.get(operation) ?? 0) + 1);
    operations.arm();
    const syncEntryStartMs = performance.now();
    try {
        let pending: Promise<T>;
        try {
            pending = run();
        } finally {
            const syncEntryDelayMs = Math.round(performance.now() - syncEntryStartMs);
            if (syncEntryDelayMs > operations.peakSyncDelayMs) {
                operations.peakSyncDelayMs = syncEntryDelayMs;
            }
        }
        return await pending;
    } finally {
        const remaining = (operations.active.get(operation) ?? 1) - 1;
        if (remaining === 0) operations.active.delete(operation);
        else operations.active.set(operation, remaining);
        // The histogram can publish after an operation returns. Keep each distinct
        // overlapping operation name in this sample, without its inputs.
        operations.recentlyCompleted.add(operation);
    }
}
