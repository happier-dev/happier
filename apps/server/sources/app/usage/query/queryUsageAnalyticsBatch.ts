import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { getUsageAnalyticsQueryRequestKey, type UsageAnalyticsQueryBatchRequest,
    type UsageAnalyticsQueryBatchResponse, type UsageAnalyticsQueryRequest } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { captureUsageAnalyticsBatch, projectUsageAnalyticsBatch, type UsageAnalyticsBatchSnapshot } from './readUsageAnalyticsBatch';
import { assertUsageReaderOpen } from './projectUsageAnalyticsDemands';
import type { UsageContributionPageSource, UsageContributionProjection } from '@happier-dev/protocol/usage/usageAnalyticsBatchDelivery';
import { UsageQueryTiming } from './usageQueryTiming';

interface RunningUsageBatch {
    addReader: (isClosed: () => boolean, signal?: AbortSignal) => void;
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
    admittedQueries: readonly UsageAnalyticsQueryRequest[], isReaderClosed: () => boolean,
    { joinedWork, projection, stream, timeoutMs, signal }: Readonly<{ joinedWork?: boolean; projection?: UsageContributionProjection;
        stream?: boolean; timeoutMs?: number; signal?: AbortSignal }> = {}) {
    signal?.throwIfAborted();
    assertUsageReaderOpen(isReaderClosed);
    const admittedQueryKeys = admittedQueries.map(getUsageAnalyticsQueryRequestKey);
    const detail = new Set(body.contributionQueries?.map(getUsageAnalyticsQueryRequestKey));
    // The single-Session autopsy uses individual rows even in an opted-in Work batch.
    const work = joinedWork ? new Set(admittedQueryKeys.filter((queryKey, index) => {
        if (!detail.has(queryKey)) return false;
        const sessionIds = admittedQueries[index]!.filters?.sessionIds;
        return !sessionIds?.length || sessionIds.some(id => id !== sessionIds[0]);
    })) : undefined;
    const singles = work?.size ? new Set([...detail].filter(queryKey => !work.has(queryKey))) : detail;
    const hasSingles = admittedQueryKeys.some(queryKey => singles.has(queryKey));
    const evidenceOnly = projection === 'evidence' && hasSingles;
    const publishBeforeDetails = stream === true && hasSingles;
    const key = createCanonicalJsonSigningInput(projectNativeJsonValueForTransport({ accountId, body,
        admittedQueries: admittedQueryKeys, ...(work?.size ? { joinedWork: true } : {}),
        ...(evidenceOnly ? { evidenceOnly: true } : {}), ...(publishBeforeDetails ? { publishBeforeDetails: true } : {}),
        ...(timeoutMs !== undefined ? { timeoutMs } : {}) }));
    let running = runningBatches.get(key);
    // A new reader must not revive work whose last reader has already closed.
    if (running?.isReaderClosed()) running = undefined;
    if (!running) {
        const readers = new Map<() => boolean, () => void>();
        const cancellation = signal ? new AbortController() : undefined;
        const sharedTiming = new UsageQueryTiming();
        const pageSources = new Map<string, UsageContributionPageSource>();
        const remove = () => {
            if (runningBatches.get(key)?.addReader === addReader) runningBatches.delete(key);
        };
        const allReadersClosed = () => {
            for (const [closed, detach] of readers) {
                if (!closed()) continue;
                detach();
                readers.delete(closed);
            }
            if (readers.size) return false;
            remove();
            cancellation?.abort();
            return true;
        };
        const addReader = (closed: () => boolean, readerSignal?: AbortSignal) => {
            const isClosed = () => readerSignal?.aborted === true || closed();
            const abort = () => { allReadersClosed(); };
            readerSignal?.addEventListener('abort', abort, { once: true });
            readers.set(isClosed, () => readerSignal?.removeEventListener('abort', abort));
        };
        addReader(isReaderClosed, signal);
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
            const summary = publishBeforeDetails ? Promise.withResolvers<UsageAnalyticsBatchSnapshot>() : undefined;
            const updateReadTiming = () => { sharedTiming.durations.read = performance.now() - readStarted; };
            const capture = captureUsageAnalyticsBatch(accountId, admittedQueries, allReadersClosed,
                singles, new Set(body.sessionQueries?.map(getUsageAnalyticsQueryRequestKey)), work, {
                    evidenceOnly,
                    timeoutMs,
                    signal: cancellation?.signal,
                    onSummariesCaptured: summary && (snapshot => {
                        updateReadTiming();
                        summary.resolve(snapshot);
                    }),
                }).finally(updateReadTiming);
            // Open the existing summary publisher outside the DB callback.
            // Detail pages remain tied to that read snapshot.
            const snapshot = await (summary ? Promise.race([summary.promise, capture]) : capture);
            const aggregateQueries: UsageAnalyticsQueryRequest[] = [];
            const detailQueries: UsageAnalyticsQueryRequest[] = [];
            for (let index = 0; index < admittedQueries.length; index += 1) {
                const query = admittedQueries[index]!;
                (detail.has(admittedQueryKeys[index]!) ? detailQueries : aggregateQueries).push(query);
            }
            // One capture and the same union projections serve both deliveries;
            // independent aggregate populations get the first projection slots.
            const projection = projectUsageAnalyticsBatch(snapshot, [...aggregateQueries, ...detailQueries],
                body.contributionQueries !== undefined,
                body.contributionQueries !== undefined, sharedTiming, body, allReadersClosed, batch => {
                    projected = batch;
                    progress?.resolve();
                    progress = createProgressDeferred();
                }, pageSources);
            const [projectedBatch, capturedBatch] = await Promise.allSettled([projection, capture]);
            if (capturedBatch.status === 'rejected') throw capturedBatch.reason;
            if (projectedBatch.status === 'rejected') throw projectedBatch.reason;
            return projectedBatch.value;
        })().finally(() => {
            remove();
            for (const detach of readers.values()) detach();
            readers.clear();
            progress?.resolve();
            progress = null;
        });
        // The stream can close before its iterator reaches the terminal result.
        void result.catch(() => {});
        running = { addReader, isReaderClosed: allReadersClosed, timing: sharedTiming, result, pageSources, slices };
        runningBatches.set(key, running);
    } else {
        running.addReader(isReaderClosed, signal);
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
