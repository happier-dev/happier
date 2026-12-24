import { PAID_AUTOMATIC_WORK_USAGE_SOURCE } from './usageSourceClassifier';
import {
    USAGE_EVENT_INGEST_REFUSALS,
    UsageEventIngestRequestSchema,
    type UsageEventIngestRefusal,
    type UsageEventIngestRefusalCode,
    type UsageEventIngestRequest,
    type UsageNativeSourceCoverage,
} from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { log } from '@/utils/logging/log';
import { isSameNativeUsageCoverageSource } from './nativeUsageSourceCoverage';
import { admitSessionCostAutomationRuns } from '@/app/automations/automationSessionCostAdmission';
import { recordNativeUsageEventBatch, recordUsageEvent } from './usageWriteService';

export type UsageEventIngestOutcome =
    | Readonly<{ status: 200; body: Readonly<{ success: true; eventId: string; createdAt: number }> }>
    | UsageEventIngestRefusal
    | Readonly<{ status: 500; body: Readonly<{ error: 'Failed to save usage event' }> }>;

// Every provider exposes these UsageEvent columns as Prisma Int, even where SQLite can store wider values.
const MAX_STORED_USAGE_TOKENS = 2 ** 31 - 1;

function exceedsStoredTokenRange(count: number | null | undefined): boolean {
    return count != null && count > MAX_STORED_USAGE_TOKENS;
}

function cannotStoreUsageEventCounters(request: UsageEventIngestRequest): boolean {
    return Object.values(request.tokens).some(exceedsStoredTokenRange)
        || (request.context !== undefined && Object.values(request.context).some(exceedsStoredTokenRange));
}

/** The one v2 usage-event ingest owner behind the HTTP route and the Session-socket event. */
export async function ingestUsageEvent(accountId: string, request: UsageEventIngestRequest): Promise<UsageEventIngestOutcome> {
    if (cannotStoreUsageEventCounters(request)) return USAGE_EVENT_INGEST_REFUSALS['event-storage-rejected'];
    try {
        const result = await recordUsageEvent(accountId, request);
        if (result.ok) {
            // The Agent's computer need not wait for what a reached cost starts.
            if (request.sessionId) void admitSessionCostAutomationRuns(accountId, request.sessionId).catch(error => log(
                { module: 'automation-session-lifecycle', level: 'error' }, `Session cost triggers failed: ${error}`));
            return { status: 200, body: { success: true, eventId: result.event.id, createdAt: result.event.createdAt.getTime() } };
        }
        return USAGE_EVENT_INGEST_REFUSALS[result.error];
    } catch (error) {
        log({ module: 'api', level: 'error' }, `Failed to save usage event: ${error}`);
        return { status: 500, body: { error: 'Failed to save usage event' } };
    }
}

/** Admit each native event once. A typed refusal stops and acknowledges the committed prefix. */
export async function ingestNativeUsageEvents(accountId: string, rows: readonly unknown[], isReaderClosed: () => boolean, sourceCoverage?: UsageNativeSourceCoverage) {
    const events: Array<Parameters<typeof recordNativeUsageEventBatch>[1][number]> = [];
    let inputRefusal: UsageEventIngestRefusalCode | undefined;
    for (const row of rows) {
        const parsed = UsageEventIngestRequestSchema.safeParse(row);
        if (!parsed.success || parsed.data.source === PAID_AUTOMATIC_WORK_USAGE_SOURCE || !parsed.data.subject
            || (sourceCoverage && !isSameNativeUsageCoverageSource(sourceCoverage, parsed.data.subject))) {
            inputRefusal = 'invalid-params';
            break;
        }
        if (cannotStoreUsageEventCounters(parsed.data)) {
            inputRefusal = 'event-storage-rejected';
            break;
        }
        events.push({ ...parsed.data, subject: parsed.data.subject });
    }
    try {
        const { acknowledgedCount, refusal, writeError } = await recordNativeUsageEventBatch(accountId, events, isReaderClosed, rows.length, sourceCoverage);
        if (writeError) {
            log({ module: 'api', level: 'error' }, `Failed to save usage event: ${writeError.cause}`);
            return { acknowledgedCount, failure: { status: 500 as const, error: 'Failed to save usage event' } };
        }
        const code = refusal ?? inputRefusal;
        const failure = code ? USAGE_EVENT_INGEST_REFUSALS[code] : undefined;
        return { acknowledgedCount, ...(failure && { failure: { status: failure.status, error: failure.body.error } }) };
    } catch (error) {
        log({ module: 'api', level: 'error' }, `Failed to save usage event: ${error}`);
        return { acknowledgedCount: 0, failure: { status: 500 as const, error: 'Failed to save usage event' } };
    }
}
