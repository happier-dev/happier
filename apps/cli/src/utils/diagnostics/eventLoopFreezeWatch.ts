import { monitorEventLoopDelay } from 'node:perf_hooks';
import { clearInterval, setInterval } from 'node:timers';

type ProcessRole = 'daemon' | 'session-host';
type Freeze = Readonly<{ processRole: ProcessRole; operation: string; maxDelayMs: number }>;

const sampleResolutionMs = 20;
const reportIntervalMs = 1_000;
// 200 ms is four 50 ms UI dispatch windows. A stall this long blocks every
// unrelated RPC in the process, regardless of that RPC's own latency budget.
const freezeThresholdMs = 200;

type OperationContext = {
    active: Map<string, number>;
    recentlyCompleted: string | undefined;
};

let context: OperationContext | undefined;

export function startEventLoopFreezeWatch(
    processRole: ProcessRole,
    warn: (fields: Freeze) => void,
    options?: Readonly<{ readActiveOperation?: () => string | undefined; onSample?: () => void }>,
): () => void {
    if (context) throw new Error('An event-loop freeze watch already owns this process');
    const operations: OperationContext = { active: new Map(), recentlyCompleted: undefined };
    context = operations;
    const histogram = monitorEventLoopDelay({ resolution: sampleResolutionMs });
    histogram.enable();
    const interval = setInterval(() => {
        const maxDelayMs = Math.round(histogram.max / 1e6);
        histogram.reset();
        options?.onSample?.();
        const completed = operations.recentlyCompleted;
        operations.recentlyCompleted = undefined;
        if (maxDelayMs < freezeThresholdMs) return;
        const operation = completed ?? operations.active.keys().next().value ?? options?.readActiveOperation?.() ?? processRole;
        warn({ processRole, operation, maxDelayMs });
    }, reportIntervalMs);
    // The test program can also see numeric platform timer declarations.
    const intervalHandle: unknown = interval;
    if (typeof intervalHandle === 'object' && intervalHandle !== null
        && 'unref' in intervalHandle && typeof intervalHandle.unref === 'function') {
        intervalHandle.unref();
    }
    return () => {
        clearInterval(interval);
        histogram.disable();
        if (context === operations) context = undefined;
    };
}

export async function observeEventLoopOperation<T>(operation: string, run: () => Promise<T>): Promise<T> {
    const operations = context;
    if (!operations) return run();
    const started = performance.now();
    operations.active.set(operation, (operations.active.get(operation) ?? 0) + 1);
    try {
        return await run();
    } finally {
        const remaining = (operations.active.get(operation) ?? 1) - 1;
        if (remaining === 0) operations.active.delete(operation);
        else operations.active.set(operation, remaining);
        // The histogram can publish after the operation returns. Keep one
        // overlapping name for the current reporting window, never its inputs.
        if (performance.now() - started >= freezeThresholdMs) operations.recentlyCompleted = operation;
    }
}
