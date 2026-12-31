import { classifyUsageHomeHttpFailure } from '@happier-dev/protocol/usage/usageHomeHttpFailure';
import { createUsageHomeHttpReadError } from './usageReadFailure';
import { UsageAnalyticsQueryBatchResponseSchema, projectUsageQueryResultIssues, type UsageAnalyticsQueryBatchRequest,
    type UsageAnalyticsQueryBatchResponse } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import type { CapturedServerReadTransport } from '@/sync/runtime/orchestration/serverScopedRpc/capturedServerReadTransport';
import { yieldToEventLoop } from '@/sync/encryption/cryptoBatchYield';
import { throwIfAborted } from '@/utils/runtime/abortSignals';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { UsageContributionProjection } from '@happier-dev/protocol/usage/usageCost';
import { createUsageNdjsonFramer } from '@happier-dev/protocol/usage/usageNdjson';
import { createUsageAnalyticsBatchDeliveryReader, formatUsageAnalyticsBatchAccept, formatUsageAnalyticsBatchPath, isUsagePriceCatalogRetained,
    USAGE_ANALYTICS_BATCH_TIMEOUT_MS } from '@happier-dev/protocol/usage/usageAnalyticsBatchDelivery';

/** Accounting batches retain their caller's Home transport and finite read lifetime. */
export async function queryUsageAnalyticsBatch(credentials: AuthCredentials,
    input: UsageAnalyticsQueryBatchRequest & Readonly<{ contributionProjection?: UsageContributionProjection }>,
    options: Readonly<{ readTransport: Pick<CapturedServerReadTransport, 'serverId' | 'read'>; signal: AbortSignal;
        onIssued?: () => void;
        priceCatalogVersion?: string;
        onRetainedPriceCatalog?: () => void;
        onChunk: (value: UsageAnalyticsQueryBatchResponse) => void }>): Promise<void> {
    throwIfAborted(options.signal);
    const path = formatUsageAnalyticsBatchPath(options.priceCatalogVersion);
    const { contributionProjection, ...wireInput } = input;
    const init = { method: 'POST', signal: options.signal, headers: {
        Authorization: `Bearer ${credentials.token}`, 'Content-Type': 'application/json',
        Accept: formatUsageAnalyticsBatchAccept(contributionProjection),
    }, body: JSON.stringify(wireInput) };
    return options.readTransport.read(path, init, { includeAuth: false, onIssued: options.onIssued, timeoutMs: USAGE_ANALYTICS_BATCH_TIMEOUT_MS }, async response => {
        throwIfAborted(options.signal);
        if (!response.ok) {
            const body: unknown = await response.json().catch(() => null);
            throw createUsageHomeHttpReadError(response.status, classifyUsageHomeHttpFailure(response.status, body),
                'Usage accounting batch unavailable', 'usage_query_failed');
        }
        const read = createUsageAnalyticsBatchDeliveryReader(wireInput.queries);
        const admit = (value: unknown) => {
            throwIfAborted(options.signal);
            const admitted = read(value);
            if (!admitted.success) throw new PluginError({ code: 'usage_query_result_invalid',
                message: 'Invalid Usage accounting response', details: { issues: projectUsageQueryResultIssues(admitted.error.issues, UsageAnalyticsQueryBatchResponseSchema) } });
            options.onChunk(admitted.data);
        };
        const contentType = response.headers.get('content-type');
        if (isUsagePriceCatalogRetained(contentType)) options.onRetainedPriceCatalog?.();
        if (!contentType?.includes('application/x-ndjson')) {
            admit(await response.json());
            return;
        }
        const reader = typeof response.body?.getReader === 'function' ? response.body.getReader() : undefined;
        const framer = createUsageNdjsonFramer();
        // A ready stream (or native text fallback) can deliver many frames in
        // one turn. Give input a turn after spending one 60 Hz frame on admission.
        const frameBudgetMs = 1000 / 60;
        let processingMs = 0;
        const admitLines = async (lines: Iterable<string>) => {
            let startedAt = performance.now();
            for (const line of lines) {
                if (processingMs + performance.now() - startedAt >= frameBudgetMs) {
                    await yieldToEventLoop();
                    throwIfAborted(options.signal);
                    processingMs = 0;
                    startedAt = performance.now();
                }
                if (/\S/.test(line)) admit(JSON.parse(line));
            }
            processingMs += performance.now() - startedAt;
        };
        try {
            // Native fetch implementations without a stream still read this one
            // response; they never fan it back out into scalar requests.
            if (!reader) {
                await admitLines(framer.write(await response.text()));
            } else {
                const decoder = new TextDecoder();
                while (true) {
                    const chunk = await reader.read();
                    throwIfAborted(options.signal);
                    await admitLines(framer.write(decoder.decode(chunk.value, { stream: !chunk.done })));
                    if (chunk.done) break;
                }
            }
            const line = framer.finish();
            if (line !== undefined) await admitLines([line]);
        } finally {
            if (reader) {
                await reader.cancel().catch(() => {});
                reader.releaseLock();
            }
        }
    });
}
