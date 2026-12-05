import {
    ProviderAccountUsageDaySummaryBatchReadV1Schema,
    type ProviderAccountUsageDaySummaryBatchFrameV1,
} from '@happier-dev/protocol/connect/providerAccountUsageDaySummary';
import {
    PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH,
    type QualifiedConnectedServiceUsageSourceV4,
} from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import type { ServedHomeRequest } from './actionHomesHttpHarness';

type SourceResolution = Extract<ProviderAccountUsageDaySummaryBatchFrameV1, { kind: 'source' }>['value'];

/** Model an Account with current records and no historical observations. */
export function serveEmptyProviderUsageCoverage(
    request: ServedHomeRequest,
    resolve: (source: QualifiedConnectedServiceUsageSourceV4) => SourceResolution,
): Response | undefined {
    if (request.path !== PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH) return undefined;
    const { queries } = ProviderAccountUsageDaySummaryBatchReadV1Schema.parse(request.body);
    const frames = queries.flatMap((query, index) => {
        const summary: ProviderAccountUsageDaySummaryBatchFrameV1 = {
            index, kind: 'summary', value: { status: 'resolved', summaries: [], missingDays: [] },
        };
        const rows: ProviderAccountUsageDaySummaryBatchFrameV1[] = [];
        if ('source' in query) {
            const resolution = resolve(query.source);
            rows.push({ index, kind: 'source', value: resolution });
            if (resolution && 'recordId' in resolution) {
                rows.push(summary);
            }
        } else {
            rows.push(summary);
            if (query.projection) {
                rows.push({ index, kind: 'projection', value: { status: 'resolved', etag: null,
                    body: { projection: null, complete: false } } });
            }
        }
        return rows;
    });
    return new Response(frames.map(frame => JSON.stringify(frame) + '\n').join(''),
        { headers: { 'Content-Type': 'application/x-ndjson' } });
}
