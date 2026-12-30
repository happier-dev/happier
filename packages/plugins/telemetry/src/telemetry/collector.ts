import { isDeepStrictEqual } from 'node:util';
import type { CaptureRuntime } from '../runtime.js';
import { createTelemetryAssignments, telemetryPartition, TELEMETRY_PARTITION_PREFIX, type TelemetryAssignment } from './assignments.js';

type CollectorRuntimeLease = { runtime: CaptureRuntime; release(): Promise<void> };

export interface TelemetryCollectorOptions {
    signal?: AbortSignal;
    port: number;
    host?: '127.0.0.1' | '0.0.0.0';
    /** Direct runtime for embedded collectors, which own its lifetime. */
    runtime?: CaptureRuntime;
    /** Production capture opens only for assignment demand or retained startup reconciliation. */
    acquireRuntime?: (assignments: readonly TelemetryAssignment[]) => Promise<CollectorRuntimeLease | undefined>;
    onRetainedStoreReconciled?: (runtime: CaptureRuntime) => Promise<void>;
    analytics?: import('../analytics/types.js').AnalyticsStore;
    onAnalyticsReconciliationFailure?: (error: unknown) => void;
    readPublicPageFile?: NonNullable<import('@happier-dev/plugin-sdk').DeploymentTelemetryServiceV1['readPublicPageFile']>;
    readAssignments: () => Promise<readonly TelemetryAssignment[]>;
    /** The existing Machine-change transport invokes this once per addressed change. */
    subscribeAssignmentsChanged: (refresh: () => Promise<void>) => () => void;
    onAssignmentsReconciled?: (assignments: readonly TelemetryAssignment[]) => void;
    onEndpointChanged?: (endpoint: string | null) => void;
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
    const { analytics } = options;
    let receiver: { endpoint: string; release: () => Promise<void> } | null = null;
    let stopped = false;
    // Reconcile offline removal from the same store, without a second persisted
    // assignment record. Local capture partitions are never selected for deletion.
    const knownPartitions = new Set<string>();
    const knownAnalyticsPartitions = new Set<string>();
    let activeAnalyticsWrite: { partition: string; done: Promise<unknown> } | undefined;
    let analyticsInventoryRead = false;
    let lease: CollectorRuntimeLease | undefined;
    let cold = true;
    if (options.runtime) {
        for (const partition of await options.runtime.store.listPartitions(TELEMETRY_PARTITION_PREFIX)) knownPartitions.add(partition);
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
        const recoveringRetainedStore = cold && assigned.size === 0;
        if (!lease && (cold || assigned.size > 0) && options.acquireRuntime) {
            lease = await options.acquireRuntime(assignments);
            if (lease) {
                for (const partition of await lease.runtime.store.listPartitions(TELEMETRY_PARTITION_PREFIX)) knownPartitions.add(partition);
            }
        }
        cold = false;
        const runtime = lease?.runtime ?? options.runtime;
        if (stopped) return;
        if (runtime && assigned.size > 0 && !receiver) {
            receiver = await runtime.acquireReceiver({
                port: options.port,
                host: options.host,
                // Required only by the generic receiver; admission always supplies
                // the authenticated Environment context before any body is read.
                context: { partition: '' },
                admit: request => admission.admit(request, refreshOnMiss),
                analytics: analytics && {
                    readPublicPageFile: options.readPublicPageFile && ((file, signal) =>
                        appliedAssignments.some(assignment => assignment.environmentId === file.environmentId)
                            ? options.readPublicPageFile!(file, signal) : Promise.resolve(new Response(null, { status: 404 }))),
                    admit: (request, key) => admission.admitAnalytics(request, key, refreshOnMiss),
                    allowsOrigin: admission.allowsOrigin,
                    recordLoss: runtime.ingest.recordLoss,
                    async ingest(partition, events) {
                        knownAnalyticsPartitions.add(partition);
                        const done = runtime.ingest.writeAnalytics(partition, events.length, () => analytics.ingest(partition, events));
                        // The Analytics receiver serializes authenticated payloads; at most one write is admitted.
                        activeAnalyticsWrite = { partition, done };
                        try { return await done; }
                        finally { activeAnalyticsWrite = undefined; }
                    },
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
        if (analytics && !analyticsInventoryRead) {
            try {
                for (const partition of await analytics.listPartitions(TELEMETRY_PARTITION_PREFIX)) knownAnalyticsPartitions.add(partition);
                analyticsInventoryRead = true;
            } catch (error) {
                options.onAnalyticsReconciliationFailure?.(error);
            }
        }
        for (const partition of assigned) knownPartitions.add(partition);
        const stalePartitions = [...new Set([...knownPartitions, ...knownAnalyticsPartitions])]
            .filter(partition => !assigned.has(partition));
        await Promise.all(stalePartitions.map(async partition => {
            if (activeAnalyticsWrite?.partition === partition) await activeAnalyticsWrite.done.catch(() => {});
            if (knownPartitions.has(partition)) await runtime?.clear(partition);
            knownPartitions.delete(partition);
            if (knownAnalyticsPartitions.has(partition)) {
                try {
                    await analytics?.clear(partition);
                    knownAnalyticsPartitions.delete(partition);
                } catch (error) {
                    options.onAnalyticsReconciliationFailure?.(error);
                }
            }
        }));
        if (assigned.size === 0 && lease && runtime) {
            if (recoveringRetainedStore) await options.onRetainedStoreReconciled?.(runtime);
            const idleLease = lease;
            lease = undefined;
            await idleLease.release();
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
            try { await receiver?.release(); }
            finally {
                receiver = null;
                await lease?.release();
                lease = undefined;
            }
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
