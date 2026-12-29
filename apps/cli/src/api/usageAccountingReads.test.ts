import { describe, expect, it, vi } from 'vitest';
import { normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { collectUsageAnalyticsBatchDelivery, encodeUsageAnalyticsBatchDelivery,
    projectUsageAnalyticsBatchDelivery, readUsageContributionProjection, USAGE_PRICE_CATALOG_VERSION_QUERY } from '@happier-dev/protocol/usage/usageAnalyticsBatchDelivery';
import { UsageAnalyticsQueryBatchRequestSchema, UsageAnalyticsQueryResponseSchema,
    type UsageAnalyticsQueryBatchResponse } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { bundledUsageModelPriceCatalog } from '@happier-dev/protocol/usage/usageModelPriceCatalog';
import { getUsageModelPriceCatalogVersion } from '@happier-dev/protocol/usage/usagePricingReuse';
import { resolveUsagePageAccountingReads } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { readUsageAccountingSnapshots } from './usageAccountingReads';

const summary = normalizeUsageQuery({ period: { startMs: 100, endMs: 200 }, includeComparison: false,
    includeSessionEvidence: false, includeWorkEvidence: false });
const detail = normalizeUsageQuery({ ...summary, period: { startMs: 50, endMs: 200 }, includeContributions: true });
const tokens = { input: 5, output: 1, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 6 };
const cost = { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' };
const value = UsageAnalyticsQueryResponseSchema.parse({ v: 1, totals: { eventCount: 1, tokens, cost }, contributions: [{
    id: 'turn-cost', observedAtMs: 140, sessionId: 'session', turnId: 'turn', agentId: 'claude', modelId: null,
    machineId: null, projectKey: null, workspaceId: null, source: 'session', tokens, cost,
}] });

async function read(
    deliver: (chunks: UsageAnalyticsQueryBatchResponse[]) => unknown,
) {
    const post = vi.fn(async (_path: string, body: unknown) => {
        const request = UsageAnalyticsQueryBatchRequestSchema.parse(body);
        const batch: UsageAnalyticsQueryBatchResponse = { v: 1, results: request.queries.map(query => ({ query, value })) };
        const chunks = [...projectUsageAnalyticsBatchDelivery(batch, request, true)];
        return { response: { status: 200, data: deliver(chunks) } };
    });
    const result = await readUsageAccountingSnapshots({ reads: resolveUsagePageAccountingReads([summary, detail], 200),
        nowMs: 200, post });
    expect(post).toHaveBeenCalledTimes(1);
    expect(new URL(post.mock.calls[0]![0], 'https://home.test').pathname).toBe('/v2/usage/query-batch');
    return result;
}

const ndjson = (chunks: UsageAnalyticsQueryBatchResponse[]) => chunks.map(chunk =>
    JSON.stringify(encodeUsageAnalyticsBatchDelivery(chunk, 'dictionary-v2'))).join('\n');

describe('CLI Accounting batch delivery', () => {
    it('asks Home for turn evidence for a Coach page without projecting explicit detail', async () => {
        const coach = normalizeUsageQuery({ ...summary, includeSessionEvidence: true, includeCoach: true });
        const projections: unknown[] = [];
        const post = async (_path: string, body: unknown, accept?: string) => {
            const request = UsageAnalyticsQueryBatchRequestSchema.parse(body);
            expect(request.contributionQueries).toEqual(request.queries);
            projections.push(readUsageContributionProjection(accept));
            const batch: UsageAnalyticsQueryBatchResponse = { v: 1, results: request.queries.map(query => ({ query, value })) };
            return { response: { status: 200, data: ndjson([...projectUsageAnalyticsBatchDelivery(batch, request, true)]) } };
        };
        for (const query of [coach, detail]) {
            const result = await readUsageAccountingSnapshots({ reads: resolveUsagePageAccountingReads([query], 200), nowMs: 200, post });
            expect(result).toMatchObject([{ status: 'available', value: { contributions: [{ id: 'turn-cost' }] } }]);
        }
        expect(projections).toEqual(['evidence', undefined]);
    });

    it('receives no catalogue bytes when Home confirms the bundled generation and preserves the admitted rates', async () => {
        const catalog = bundledUsageModelPriceCatalog;
        const version = getUsageModelPriceCatalogVersion(catalog);
        const catalogueSizes: number[] = [];
        const post = async (path: string, body: unknown) => {
            const request = UsageAnalyticsQueryBatchRequestSchema.parse(body);
            const url = new URL(path, 'https://home.test');
            const retained = url.searchParams.get(USAGE_PRICE_CATALOG_VERSION_QUERY) === version;
            const batch: UsageAnalyticsQueryBatchResponse = { v: 1,
                ...(retained ? {} : { priceCatalog: catalog }),
                results: request.queries.map(query => ({ query, value })),
            };
            catalogueSizes.push(batch.priceCatalog ? Buffer.byteLength(JSON.stringify(batch.priceCatalog)) : 0);
            return { response: { status: 200, data: ndjson([...projectUsageAnalyticsBatchDelivery(batch, request, true)]), headers: {
                'content-type': retained ? 'application/x-ndjson; price-catalog="retained"; charset=utf-8' : 'application/x-ndjson',
            } } };
        };
        const result = await readUsageAccountingSnapshots({ reads: resolveUsagePageAccountingReads([summary], 200),
            nowMs: 200, offerBundledPriceCatalog: true, post });
        expect(catalogueSizes).toEqual([0]);
        expect(result).toMatchObject([{ status: 'available', value: { totals: { tokens }, priceCatalog: catalog } }]);
    });

    it('uses the delivered catalogue when Home has a newer generation', async () => {
        const catalog = { ...bundledUsageModelPriceCatalog, provenance: {
            ...bundledUsageModelPriceCatalog.provenance, asOfMs: bundledUsageModelPriceCatalog.provenance.asOfMs + 1,
        } };
        const post = async (_path: string, body: unknown) => {
            const request = UsageAnalyticsQueryBatchRequestSchema.parse(body);
            const batch: UsageAnalyticsQueryBatchResponse = { v: 1, priceCatalog: catalog,
                results: request.queries.map(query => ({ query, value })),
            };
            const data = collectUsageAnalyticsBatchDelivery(projectUsageAnalyticsBatchDelivery(batch, request, false));
            return { response: { status: 200, data, headers: { 'content-type': 'application/json' } } };
        };
        const result = await readUsageAccountingSnapshots({ reads: resolveUsagePageAccountingReads([summary], 200),
            nowMs: 200, offerBundledPriceCatalog: true, post });
        expect(result).toMatchObject([{ status: 'available', value: { totals: { tokens }, priceCatalog: catalog } }]);
    });

    it.each([['compact JSON', collectUsageAnalyticsBatchDelivery], ['compact NDJSON', ndjson]] as const)(
        'returns complete selected details and a summary through %s', async (_format, deliver) => {
            const result = await read(deliver);
            expect(result).toHaveLength(2);
            expect(result[0]).toMatchObject({ status: 'available', value: { totals: { tokens } } });
            expect(result[0]).not.toHaveProperty('value.contributions');
            expect(result[1]).toMatchObject({ status: 'available', value: { contributions: [{ id: 'turn-cost', tokens }] } });
        },
    );

    it.each([['compact JSON', collectUsageAnalyticsBatchDelivery], ['compact NDJSON', ndjson]] as const)(
        'retains a completed summary when a sibling detail is incomplete over %s', async (_format, deliver) => {
            const result = await read(chunks => deliver(chunks.slice(0, -1)));
            expect(result).toHaveLength(2);
            expect(result[0]).toMatchObject({ status: 'available', value: { totals: { tokens } } });
            expect(result[1]).toMatchObject({ status: 'error', errorCode: 'usage_query_result_invalid',
                details: { issues: [{ code: 'incomplete_batch', path: ['contributionPages'] }] } });
        },
    );

    it.each([
        ['detail before its header', 'detail_header_missing', (chunks) => [chunks.at(-1)!, ...chunks.slice(0, -1)]],
        ['unsolicited detail page', 'detail_header_missing', (chunks) => [...chunks, { v: 1, results: [], contributionPages: [{
            ...chunks.at(-1)!.contributionPages![0]!, query: chunks[1]!.results[0]!.query,
        }] }]],
        ['unsolicited result', 'result_membership', (chunks) => [...chunks, { v: 1, results: [{
            ...chunks[1]!.results[0]!, query: { ...chunks[1]!.results[0]!.query, dateRange: { startMs: 15, endMs: 25 } },
        }] }]],
    ] satisfies [string, string, (chunks: UsageAnalyticsQueryBatchResponse[]) => UsageAnalyticsQueryBatchResponse[]][])(
        'refuses a response with %s using the batch diagnostic', async (_case, code, corrupt) => {
            const result = await read(chunks => ndjson(corrupt(chunks)));
            expect(result).toHaveLength(2);
            for (const snapshot of result) {
                expect(snapshot).toMatchObject({ status: 'error', errorCode: 'usage_query_result_invalid',
                    details: { issues: [{ code }] } });
            }
        },
    );
});
