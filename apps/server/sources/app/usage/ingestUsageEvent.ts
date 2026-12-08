import { USAGE_EVENT_INGEST_REFUSALS, UsageEventIngestRequestSchema, type UsageEventIngestRefusal, type UsageEventIngestRequest } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { log } from '@/utils/logging/log';
import { recordNativeUsageEventBatch, recordUsageEvent } from './usageWriteService';

export type UsageEventIngestOutcome =
    | Readonly<{ status: 200; body: Readonly<{ success: true; eventId: string; createdAt: number }> }>
    | UsageEventIngestRefusal
    | Readonly<{ status: 500; body: Readonly<{ error: 'Failed to save usage event' }> }>;

/** The one v2 usage-event ingest owner behind the HTTP route and the Session-socket event. */
export async function ingestUsageEvent(accountId: string, request: UsageEventIngestRequest): Promise<UsageEventIngestOutcome> {
    try {
        const result = await recordUsageEvent(accountId, request);
        if (result.ok) {
            return { status: 200, body: { success: true, eventId: result.event.id, createdAt: result.event.createdAt.getTime() } };
        }
        return USAGE_EVENT_INGEST_REFUSALS[result.error];
    } catch (error) {
        log({ module: 'api', level: 'error' }, `Failed to save usage event: ${error}`);
        return { status: 500, body: { error: 'Failed to save usage event' } };
    }
}

/** Admit each native event once. A typed refusal stops and acknowledges the committed prefix. */
export async function ingestNativeUsageEvents(accountId: string, rows: readonly unknown[], isReaderClosed: () => boolean) {
    const events: Array<Parameters<typeof recordNativeUsageEventBatch>[1][number]> = [];
    for (const row of rows) {
        const parsed = UsageEventIngestRequestSchema.safeParse(row);
        if (!parsed.success || !parsed.data.subject) break;
        events.push({ ...parsed.data, subject: parsed.data.subject });
    }
    try {
        const { acknowledgedCount, refusal, writeError } = await recordNativeUsageEventBatch(accountId, events, isReaderClosed);
        if (writeError) {
            log({ module: 'api', level: 'error' }, `Failed to save usage event: ${writeError.cause}`);
            return { acknowledgedCount, failure: { status: 500 as const, error: 'Failed to save usage event' } };
        }
        const failure = refusal ? USAGE_EVENT_INGEST_REFUSALS[refusal]
            : events.length < rows.length ? USAGE_EVENT_INGEST_REFUSALS['invalid-params'] : undefined;
        return { acknowledgedCount, ...(failure && { failure: { status: failure.status, error: failure.body.error } }) };
    } catch (error) {
        log({ module: 'api', level: 'error' }, `Failed to save usage event: ${error}`);
        return { acknowledgedCount: 0, failure: { status: 500 as const, error: 'Failed to save usage event' } };
    }
}
