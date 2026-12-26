import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { getUsageAnalyticsQueryRequestKey, type UsageAnalyticsQueryBatchRequest,
    type UsageAnalyticsQueryBatchResponse, type UsageAnalyticsQueryRequest } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { captureUsageAnalyticsBatch, projectUsageAnalyticsBatch } from './readUsageAnalyticsBatch';
import { assertUsageReaderOpen } from './projectUsageAnalyticsDemands';
import type { UsageContributionPageSource } from '@happier-dev/protocol/usage/usageAnalyticsBatchDelivery';
import { UsageQueryTiming } from './usageQueryTiming';

interface RunningUsageBatch {
    readers: Set<() => boolean>;
    isReaderClosed: () => boolean;
    timing: UsageQueryTiming;
    result: Promise<UsageAnalyticsQueryBatchResponse>;
    pageSources: ReadonlyMap<string, UsageContributionPageSource>;
    slices: () => AsyncGenerator<UsageAnalyticsQueryBatchResponse, void>;
}

const runningBatches = new Map<string, RunningUsageBatch>();

function createProgressDeferred() {
    let resolve!: () => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<void>((onResolve, onReject) => {
        resolve = onResolve;
        reject = onReject;
    });
    return { promise, resolve, reject };
}

/** Share only running computation, after each caller's own authentication and admission. */
export function startUsageAnalyticsBatch(accountId: string, body: UsageAnalyticsQueryBatchRequest,
    admittedQueries: readonly UsageAnalyticsQueryRequest[], isReaderClosed: () => boolean) {
    assertUsageReaderOpen(isReaderClosed);
    const admittedQueryKeys = admittedQueries.map(getUsageAnalyticsQueryRequestKey);
    const key = createCanonicalJsonSigningInput(projectNativeJsonValueForTransport({ accountId, body,
        admittedQueries: admittedQueryKeys }));
    let running = runningBatches.get(key);
    // A new reader must not revive work whose last reader has already closed.
    if (running?.isReaderClosed()) running = undefined;
    if (running) running.readers.add(isReaderClosed);
    else {
        const readers = new Set([isReaderClosed]);
        const sharedTiming = new UsageQueryTiming();
        const pageSources = new Map<string, UsageContributionPageSource>();
        const remove = () => {
            if (runningBatches.get(key)?.readers === readers) runningBatches.delete(key);
        };
        const allReadersClosed = () => {
            for (const closed of readers) if (closed()) readers.delete(closed);
            if (readers.size) return false;
            remove();
            return true;
        };
        let projected: UsageAnalyticsQueryBatchResponse | undefined;
        let progress: ReturnType<typeof createProgressDeferred> | null = createProgressDeferred();
        const slices = async function* (): AsyncGenerator<UsageAnalyticsQueryBatchResponse, void> {
            let index = 0;
            while (true) {
                if (projected && index < projected.results.length) {
                    if (index === 0) yield { v: 1, ...(projected.priceCatalog ? { priceCatalog: projected.priceCatalog } : {}), results: [] };
                    yield { v: 1, results: [projected.results[index++]!] };
                } else if (progress) {
                    await progress.promise;
                } else {
                    await result;
                    return;
                }
            }
        };
        const result = (async () => {
            const readStarted = performance.now();
            let snapshot;
            const detail = new Set(body.contributionQueries?.map(getUsageAnalyticsQueryRequestKey));
            try { snapshot = await captureUsageAnalyticsBatch(accountId, admittedQueries, allReadersClosed,
                detail, new Set(body.sessionQueries?.map(getUsageAnalyticsQueryRequestKey))); }
            finally { sharedTiming.durations.read += performance.now() - readStarted; }
            const aggregateQueries: UsageAnalyticsQueryRequest[] = [];
            const detailQueries: UsageAnalyticsQueryRequest[] = [];
            for (let index = 0; index < admittedQueries.length; index += 1) {
                const query = admittedQueries[index]!;
                (detail.has(admittedQueryKeys[index]!) ? detailQueries : aggregateQueries).push(query);
            }
            // One capture and the same union projections serve both deliveries;
            // independent aggregate populations get the first projection slots.
            return projectUsageAnalyticsBatch(snapshot, [...aggregateQueries, ...detailQueries],
                body.contributionQueries !== undefined,
                body.contributionQueries !== undefined, sharedTiming, body, allReadersClosed, batch => {
                    projected = batch;
                    progress?.resolve();
                    progress = createProgressDeferred();
                }, pageSources);
        })().finally(() => {
            remove();
            readers.clear();
            progress?.resolve();
            progress = null;
        });
        // The stream can close before its iterator reaches the terminal result.
        void result.catch(() => {});
        running = { readers, isReaderClosed: allReadersClosed, timing: sharedTiming, result, pageSources, slices };
        runningBatches.set(key, running);
    }
    return running;
}

export function copyUsageBatchProjectionTiming(source: UsageQueryTiming, timing: UsageQueryTiming): void {
    // Shared compute phases are the same; admission and encoding belong to this reader.
    const { auth, serialize } = timing.durations;
    Object.assign(timing.durations, source.durations, { auth, serialize });
}

export async function queryUsageAnalyticsBatch(accountId: string, body: UsageAnalyticsQueryBatchRequest,
    admittedQueries: readonly UsageAnalyticsQueryRequest[], isReaderClosed: () => boolean,
    timing?: UsageQueryTiming): Promise<UsageAnalyticsQueryBatchResponse> {
    const running = startUsageAnalyticsBatch(accountId, body, admittedQueries, isReaderClosed);
    try { return await running.result; }
    finally { if (timing) copyUsageBatchProjectionTiming(running.timing, timing); }
}
