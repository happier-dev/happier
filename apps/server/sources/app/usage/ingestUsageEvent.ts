import { PAID_AUTOMATIC_WORK_USAGE_SOURCE } from './usageSourceClassifier';
import {
    USAGE_EVENT_INGEST_REFUSALS,
    UsageEventIngestRequestSchema,
    type UsageAccountRuntimeEventIngestRequest,
    type UsageEventIngestRefusal,
    type UsageEventIngestRefusalCode,
    type UsageEventIngestRequest,
    type UsageNativeSourceCoverage,
} from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { log } from '@/utils/logging/log';
import { isSameNativeUsageCoverageSource } from './nativeUsageSourceCoverage';
import { admitSessionCostAutomationRuns } from '@/app/automations/automationSessionCostAdmission';
import type { SessionLifecyclePoolTransport } from '@/app/automations/automationSessionLifecycleAdmission';
import { recordNativeUsageEventBatch, recordUsageEvent, type NewLinkedUsageObservation } from './usageWriteService';

function checkRecordedSessionCost(accountId: string, observation: NewLinkedUsageObservation | Readonly<{ sessionId: string; turnId?: string }>,
    transport?: SessionLifecyclePoolTransport): void {
    void admitSessionCostAutomationRuns(accountId, observation, transport).catch(error => log(
        { module: 'automation-session-lifecycle', level: 'error' }, `Session cost triggers failed: ${error}`));
}

export type UsageEventIngestOutcome =
    | Readonly<{ status: 200; body: Readonly<{ success: true; eventId: string; createdAt: number }> }>
    | UsageEventIngestRefusal
    | Readonly<{ status: 500; body: Readonly<{ error: 'Failed to save usage event' }> }>;

/** The one v2 usage-event ingest owner behind the HTTP route and the Session-socket event. */
export async function ingestUsageEvent(accountId: string, input: UsageEventIngestRequest | UsageAccountRuntimeEventIngestRequest,
    poolTransport?: SessionLifecyclePoolTransport, isReaderClosed?: () => boolean): Promise<UsageEventIngestOutcome> {
    const { subject, ...event } = input;
    const overlap = 'overlap' in event ? event.overlap : undefined;
    const request: UsageEventIngestRequest = subject?.kind === 'account_runtime'
        ? {
            ...event,
            ...(overlap ? { machineId: overlap.machineId, metadata: { usageAccounting: {
                path: 'runtime', nativeSessionKey: overlap.nativeSessionKey, responseKey: overlap.responseKey,
            } } } : {}),
        }
        : { ...event, subject };
    try {
        const result = await recordUsageEvent(accountId, request, isReaderClosed);
        if (result.ok) {
            // The Agent's computer need not wait for what a reached cost starts.
            if (result.newSessionUsage) checkRecordedSessionCost(accountId, result.newSessionUsage, poolTransport);
            if (result.newLinkedUsage) {
                for (const observation of result.newLinkedUsage) checkRecordedSessionCost(accountId, observation, poolTransport);
            }
            return { status: 200, body: { success: true, eventId: result.event.id, createdAt: result.event.createdAt.getTime() } };
        }
        return USAGE_EVENT_INGEST_REFUSALS[result.error];
    } catch (error) {
        log({ module: 'api', level: 'error' }, `Failed to save usage event: ${error}`);
        return { status: 500, body: { error: 'Failed to save usage event' } };
    }
}

/** Admit each native event once. A typed refusal stops and acknowledges the committed prefix. */
export async function ingestNativeUsageEvents(accountId: string, rows: readonly unknown[], isReaderClosed: () => boolean,
    sourceCoverage?: UsageNativeSourceCoverage, poolTransport?: SessionLifecyclePoolTransport) {
    const events: Array<Parameters<typeof recordNativeUsageEventBatch>[1][number]> = [];
    let inputRefusal: UsageEventIngestRefusalCode | undefined;
    for (const row of rows) {
        const parsed = UsageEventIngestRequestSchema.safeParse(row);
        if (!parsed.success || parsed.data.source === PAID_AUTOMATIC_WORK_USAGE_SOURCE || !parsed.data.subject
            || (sourceCoverage && !isSameNativeUsageCoverageSource(sourceCoverage, parsed.data.subject))) {
            inputRefusal = 'invalid-params';
            break;
        }
        events.push({ ...parsed.data, subject: parsed.data.subject });
    }
    try {
        const { acknowledgedCount, refusal, writeError, newLinkedUsage } = await recordNativeUsageEventBatch(accountId, events, isReaderClosed, rows.length, sourceCoverage);
        if (newLinkedUsage) {
            for (const observation of newLinkedUsage) checkRecordedSessionCost(accountId, observation, poolTransport);
        }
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
