import { classifyUsageHomeHttpFailure } from '@happier-dev/protocol/usage/usageHomeHttpFailure';
import { createUsageHomeHttpReadError } from './usageReadFailure';
import { UsageAnalyticsQueryBatchResponseSchema, projectUsageQueryResultIssues, type UsageAnalyticsQueryBatchRequest,
    type UsageAnalyticsQueryBatchResponse } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import type { CapturedServerReadTransport } from '@/sync/runtime/orchestration/serverScopedRpc/capturedServerReadTransport';
import { throwIfAborted } from '@/utils/runtime/abortSignals';
import { readServerEnabledBit } from '@happier-dev/protocol/features/serverEnabledBit';
import { getServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { UsageContributionProjection } from '@happier-dev/protocol/usage/usageCost';
import { createUsageNdjsonFramer } from '@happier-dev/protocol/usage/usageNdjson';
import { USAGE_PRICE_CATALOG_VERSION_QUERY, USAGE_PRICE_CATALOG_RETAINED } from '@happier-dev/protocol/usage/usageAnalyticsBatchDelivery';

/** Accounting batches retain their caller's Home transport and finite read lifetime. */
export async function queryUsageAnalyticsBatch(credentials: AuthCredentials,
    input: UsageAnalyticsQueryBatchRequest & Readonly<{ contributionProjection?: UsageContributionProjection }>,
    options: Readonly<{ readTransport: Pick<CapturedServerReadTransport, 'serverId' | 'read'>; signal: AbortSignal;
        onIssued?: () => void;
        priceCatalogVersion?: string;
        onRetainedPriceCatalog?: () => void;
        onChunk: (value: UsageAnalyticsQueryBatchResponse) => void }>): Promise<void> {
    const features = options.readTransport.serverId
        ? await getServerFeaturesSnapshot({ serverId: options.readTransport.serverId, signal: options.signal })
        : null;
    throwIfAborted(options.signal);
    const compact = features?.status === 'ready'
        && readServerEnabledBit(features.features, 'usage.compactBatch') === true;
    const catalogVersion = options.priceCatalogVersion;
    const path = catalogVersion
        ? `/v2/usage/query-batch?${USAGE_PRICE_CATALOG_VERSION_QUERY}=${catalogVersion}`
        : '/v2/usage/query-batch';
    const { contributionProjection, ...wireInput } = input;
    const init = { method: 'POST', signal: options.signal, headers: {
        Authorization: `Bearer ${credentials.token}`, 'Content-Type': 'application/json',
        Accept: ['application/x-ndjson', 'contribution-encoding=dictionary',
            ...(contributionProjection ? [`contribution-projection=${contributionProjection}`] : []),
        ].join('; '),
    // Strict older Homes cannot parse per-query delivery selectors. Retain this
    // wire translation until every supported/development Home advertises compactBatch.
    }, body: JSON.stringify(compact || input.contributionQueries === undefined ? wireInput
        : { queries: input.queries, includeContributions: true }) };
    return options.readTransport.read(path, init, { includeAuth: false, onIssued: options.onIssued }, async response => {
        throwIfAborted(options.signal);
        if (!response.ok) {
            const body: unknown = await response.json().catch(() => null);
            throw createUsageHomeHttpReadError(response.status, classifyUsageHomeHttpFailure(response.status, body),
                'Usage accounting batch unavailable', 'usage_query_failed');
        }
        const admit = (value: unknown) => {
            throwIfAborted(options.signal);
            const admitted = UsageAnalyticsQueryBatchResponseSchema.safeParse(value);
            if (!admitted.success) throw new PluginError({ code: 'usage_query_result_invalid',
                message: 'Invalid Usage accounting response', details: { issues: projectUsageQueryResultIssues(admitted.error.issues, UsageAnalyticsQueryBatchResponseSchema) } });
            options.onChunk(admitted.data);
        };
        const contentType = response.headers.get('content-type');
        // Fastify can quote token values when it adds a charset.
        if (contentType?.split(';').some(parameter =>
            parameter.trim().replace(/="([^"]*)"$/, '=$1') === USAGE_PRICE_CATALOG_RETAINED))
            options.onRetainedPriceCatalog?.();
        if (!contentType?.includes('application/x-ndjson')) {
            admit(await response.json());
            return;
        }
        const reader = typeof response.body?.getReader === 'function' ? response.body.getReader() : undefined;
        const framer = createUsageNdjsonFramer();
        const admitLine = (line: string) => { if (/\S/.test(line)) admit(JSON.parse(line)); };
        // Native fetch implementations without a stream still read this one
        // response; they never fan it back out into scalar requests.
        if (!reader) {
            for (const line of framer.write(await response.text())) admitLine(line);
            const line = framer.finish();
            if (line !== undefined) admitLine(line);
            return;
        }
        const decoder = new TextDecoder();
        try {
            while (true) {
                const chunk = await reader.read();
                throwIfAborted(options.signal);
                for (const line of framer.write(decoder.decode(chunk.value, { stream: !chunk.done }))) admitLine(line);
                if (chunk.done) break;
            }
            const line = framer.finish();
            if (line !== undefined) admitLine(line);
        } finally {
            await reader.cancel().catch(() => {});
            reader.releaseLock();
        }
    });
}
