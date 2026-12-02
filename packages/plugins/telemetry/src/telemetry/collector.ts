import { isDeepStrictEqual } from 'node:util';
import type { CaptureRuntime } from '../runtime.js';
import { createTelemetryAssignments, telemetryPartition, TELEMETRY_PARTITION_PREFIX, type TelemetryAssignment } from './assignments.js';

export interface TelemetryCollectorOptions {
    signal?: AbortSignal;
    port: number;
    host?: '127.0.0.1' | '0.0.0.0';
    runtime: CaptureRuntime;
    analytics?: import('../analytics/types.js').AnalyticsStore;
    readAssignments: () => Promise<readonly TelemetryAssignment[]>;
    /** The existing Machine-change transport invokes this once per addressed change. */
    subscribeAssignmentsChanged: (refresh: () => Promise<void>) => () => void;
    onAssignmentsReconciled?: (assignments: readonly TelemetryAssignment[]) => void;
    onEndpointChanged?: (endpoint: string | null) => void;
    onAnalyticsUnavailable?: () => void;
    /** Affected exception groups after their occurrences committed, for the native issue writer. */
    onExceptionsCommitted?: (environment: Readonly<{ partition: string; environmentId: string }>, fingerprints: readonly string[]) => void;
    onTraceBatchCommitted?: (partition: string, traceIds: readonly string[]) => void;
}

export interface TelemetryCollector {
    endpoint(): string | null;
    assignment(environmentId: string): TelemetryAssignment | undefined;
    refresh(): Promise<void>;
    stop(): Promise<void>;
}

export async function startTelemetryCollector(options: TelemetryCollectorOptions): Promise<TelemetryCollector> {
    const admission = createTelemetryAssignments();
    const knownPartitions = new Set<string>();
    const analyticsPartitions = new Set<string>();
    let analyticsInventoryRead = false;
    let receiver: { endpoint: string; release: () => Promise<void> } | null = null;
    let stopped = false;
    // Reconcile offline removal from the same store, without a second persisted
    // assignment record. Local capture partitions are never selected for deletion.
    for (const partition of await options.runtime.store.listPartitions()) {
        if (partition.startsWith(TELEMETRY_PARTITION_PREFIX)) knownPartitions.add(partition);
    }
    let pending = Promise.resolve();
    let assignmentReads = Promise.resolve();
    let appliedAssignments: readonly TelemetryAssignment[] = [];
    let changeEpoch = 0;
    let missRefreshedEpoch = -1;
    let inFlightMissRefresh: Promise<void> | null = null;

    function readAndApplyAssignments(): Promise<readonly TelemetryAssignment[]> {
        const read = assignmentReads.then(async () => {
            if (stopped) return [];
            const assignments = await options.readAssignments();
            if (!stopped && !isDeepStrictEqual(appliedAssignments, assignments)) {
                appliedAssignments = assignments;
                admission.replace(assignments);
                options.onAssignmentsReconciled?.(assignments);
            }
            return assignments;
        });
        assignmentReads = read.then(() => {}, () => {});
        return read;
    }

    function refreshOnMiss(): Promise<void> {
        if (stopped) return Promise.resolve();
        // Await only the read and admission update. Receiver release waits for
        // in-flight HTTP requests, including the request asking for this read.
        // Coalesce overlapping misses into one single-flight read and allow at
        // most one successful miss read per change epoch until the next pushed
        // change or explicit refresh advances changeEpoch.
        if (inFlightMissRefresh) return inFlightMissRefresh;
        if (missRefreshedEpoch === changeEpoch) return Promise.resolve();
        const epochAtStart = changeEpoch;
        const refreshPromise = readAndApplyAssignments()
            .then(() => {
                if (missRefreshedEpoch < epochAtStart) missRefreshedEpoch = epochAtStart;
            })
            .finally(() => {
                if (inFlightMissRefresh === refreshPromise) inFlightMissRefresh = null;
            });
        inFlightMissRefresh = refreshPromise;
        return refreshPromise;
    }

    async function reconcile(): Promise<void> {
        if (stopped) return;
        const assignments = await readAndApplyAssignments();
        if (stopped) return;
        const assigned = new Set(assignments.map(assignment => telemetryPartition(assignment.environmentId)));
        if (assigned.size > 0 && !receiver) {
            receiver = await options.runtime.acquireReceiver({
                port: options.port,
                host: options.host,
                // Required only by the generic receiver; admission always supplies
                // the authenticated Environment context before any body is read.
                context: { partition: '' },
                admit: request => admission.admit(request, refreshOnMiss),
                analytics: options.analytics && {
                    admit: (request, key) => admission.admitAnalytics(request, key, refreshOnMiss),
                    allowsOrigin: admission.allowsOrigin,
                    ingest: options.analytics.ingest,
                },
                writerAvailable: () => !stopped && options.signal?.aborted !== true,
                onExceptionsCommitted: (context, fingerprints) => options.onExceptionsCommitted?.({ partition: context.partition,
                    environmentId: context.partition.slice(TELEMETRY_PARTITION_PREFIX.length) }, fingerprints),
                onTraceBatchCommitted: (context, traceIds) => options.onTraceBatchCommitted?.(context.partition, traceIds),
            });
            options.onEndpointChanged?.(receiver.endpoint);
        } else if (assigned.size === 0 && receiver) {
            options.onEndpointChanged?.(null);
            await receiver.release();
            receiver = null;
        }
        // The analytics DB is optional to the collector. Keep OTLP running if
        // its inventory fails; retry reconciliation on the next assignment push.
        try {
            if (options.analytics && !analyticsInventoryRead) {
                for (const partition of await options.analytics.listPartitions()) analyticsPartitions.add(partition);
                analyticsInventoryRead = true;
            }
            for (const partition of analyticsPartitions) {
                if (assigned.has(partition)) continue;
                await options.analytics?.clear(partition);
                analyticsPartitions.delete(partition);
            }
        } catch { options.onAnalyticsUnavailable?.(); }
        for (const { environmentId, capabilities } of assignments) {
            if (capabilities?.events === true) analyticsPartitions.add(telemetryPartition(environmentId));
        }
        for (const partition of assigned) knownPartitions.add(partition);
        for (const partition of knownPartitions) {
            if (assigned.has(partition)) continue;
            await options.runtime.clear(partition);
            knownPartitions.delete(partition);
        }
    }

    function refresh(): Promise<void> {
        if (stopped) return Promise.resolve();
        changeEpoch++;
        // Changes and initial adoption share one reconciliation. A failed read is
        // reported to its caller; a later pushed change can still recover it.
        pending = pending.then(reconcile, reconcile);
        return pending;
    }
    const unsubscribe = options.subscribeAssignmentsChanged(refresh);
    async function stop(): Promise<void> {
        if (stopped) return;
        stopped = true;
        unsubscribe();
        try { await pending; }
        finally {
            admission.replace([]);
            if (receiver) options.onEndpointChanged?.(null);
            await receiver?.release();
            receiver = null;
        }
    }
    try { await refresh(); }
    catch (error) {
        await stop().catch(() => {});
        throw error;
    }
    return { endpoint: () => receiver?.endpoint ?? null,
        assignment: environmentId => appliedAssignments.find(assignment => assignment.environmentId === environmentId),
        refresh, stop };
}
