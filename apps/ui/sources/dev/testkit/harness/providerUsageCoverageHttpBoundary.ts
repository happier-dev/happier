import {
    ProviderAccountUsageDaySummaryBatchReadV1Schema,
    ProviderAccountUsageDaySummaryBatchFrameV1Schema,
    type ProviderAccountUsageDaySummaryBatchQueryV1,
    type ProviderAccountUsageDaySummaryBatchFrameV1,
} from '@happier-dev/protocol/connect/providerAccountUsageDaySummary';
import {
    PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH,
    type QualifiedConnectedServiceUsageSourceV4,
} from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import type { ServedHomeRequest } from './actionHomesHttpHarness';

type ValuedFrame = Extract<ProviderAccountUsageDaySummaryBatchFrameV1, { value: unknown }>;
type FrameValue<K extends ValuedFrame['kind']> = Extract<ValuedFrame, { kind: K }>['value'];
type CoverageQuery = Extract<ProviderAccountUsageDaySummaryBatchQueryV1, { source: unknown } | { recordId: string }>;
type RecordBody = Extract<FrameValue<'record'>, { status: 'resolved' }>['body'];
type RecordRead = RecordBody | 'read_failed' | null;
type SummaryBody = Omit<Extract<FrameValue<'summary'>, { status: 'resolved' }>, 'status'>;
type ProjectionBody = Extract<FrameValue<'projection'>, { status: 'resolved' }>['body'];

/** Model the Home's finite stream with the requested frames for each admitted source. */
export function serveProviderUsageCoverage(request: ServedHomeRequest, handlers: Readonly<{
    resolve(source: QualifiedConnectedServiceUsageSourceV4): FrameValue<'source'>;
    readRecord(recordId: string): RecordRead | Promise<RecordRead>;
    readSummary?(recordId: string, range: CoverageQuery['range']): SummaryBody;
    readProjection?(recordId: string, demand: NonNullable<CoverageQuery['projection']>): ProjectionBody;
}>): Response | undefined {
    if (request.path !== PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH) return undefined;
    const { queries } = ProviderAccountUsageDaySummaryBatchReadV1Schema.parse(request.body);
    const encoder = new TextEncoder();
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
        start(controller) {
            const send = (frame: ProviderAccountUsageDaySummaryBatchFrameV1) => {
                if (!cancelled) {
                    const value = ProviderAccountUsageDaySummaryBatchFrameV1Schema.parse(frame);
                    controller.enqueue(encoder.encode(JSON.stringify(value) + '\n'));
                }
            };
            const serve = async (query: ProviderAccountUsageDaySummaryBatchQueryV1, index: number) => {
                if (!('source' in query || 'recordId' in query)) {
                    send({ index, kind: 'read_failed' });
                    return;
                }
                let recordId: string;
                if ('source' in query) {
                    const resolution = handlers.resolve(query.source);
                    send({ index, kind: 'source', value: resolution });
                    if (!resolution || !('recordId' in resolution)) return;
                    recordId = resolution.recordId;
                    if (query.includeCurrent) {
                        const record = await handlers.readRecord(recordId);
                        if (record === 'read_failed') {
                            send({ index, kind: 'read_failed' });
                            return;
                        }
                        send({ index, kind: 'record', value: record ? { status: 'resolved', body: record } : { status: 'not_found' } });
                    }
                } else {
                    recordId = query.recordId;
                }
                if (query.includeCoverage) {
                    const summary = handlers.readSummary?.(recordId, query.range) ?? { summaries: [], missingDays: [] };
                    send({ index, kind: 'summary', value: { status: 'resolved', ...summary } });
                }
                if (query.projection) {
                    const body = handlers.readProjection?.(recordId, query.projection) ?? { projection: null, complete: false };
                    send({ index, kind: 'projection', value: { status: 'resolved', etag: null, body } });
                }
            };
            void Promise.all(queries.map(serve)).then(() => {
                if (!cancelled) controller.close();
            }, error => {
                if (!cancelled) controller.error(error);
            });
        },
        cancel() { cancelled = true; },
    });
    return new Response(body, { headers: { 'Content-Type': 'application/x-ndjson' } });
}
