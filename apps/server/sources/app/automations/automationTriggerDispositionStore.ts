import type { Prisma } from '@prisma/client';
import {
    AutomationMissedIssueEvidenceV1Schema,
    DEFAULT_MAX_TRIGGER_DISPOSITIONS_PER_TRIGGER_V1,
    MACHINE_RESTRICTED_TRIGGER_REASON_V1,
    type AutomationTriggerDispositionCodeV1,
    type AutomationTriggerDispositionEntryV1,
} from '@happier-dev/protocol/automations/automationTriggerDispositionV1';
import { buildAutomationTriggerDispositionChangeEntityIdV1 } from '@happier-dev/protocol/changes';

import { markAccountProjectionChanges } from '@/app/changes/markAccountChanged';
import { workflowRunSqlEnumList, workflowRunSqlIdentifier as id } from '@/app/workflows/workflowRunAttention';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { getDbProviderFromEnv, prismaRuntime } from '@/storage/prisma';

import { validateAutomationStoredContentEnvelopeOuterForMode } from './automationStoredContentRead';
import { readSharedWorkflowTriggerRecipientsInTx } from './automationSharedWorkflowSummaries';
import { AUTOMATION_RUN_TERMINAL_STATES, type AutomationRunTerminalState } from './automationTypes';

export const RECOVERY_ROTATED_SCHEDULE_REASON = 'automation_rearm_required';

type NonRunDisposition = Exclude<AutomationTriggerDispositionCodeV1, 'admitted_ran' | 'cancelled' | 'failed'>;

export type AutomationTriggerDispositionWrite = Readonly<{
    automationId: string;
    triggerId: string;
}> & (Readonly<{
    disposition: NonRunDisposition;
    reasonCode?: string;
    filterRuleIndex?: number;
    sourceMachineId?: string;
    id?: string;
    /** Protected webhook evidence or a Home crossing retained by a placement refusal. */
    missedIssueEvidenceEnvelope?: string;
    runId?: string;
}> | Readonly<{ runId: string }>);

export type EventOccurrence = Readonly<{ triggerId: string; occurrenceKey: string }>;

/** Webhook settlements keep their existing ID. Retryable refusals have one ID per cause. */
export function eventOccurrenceDispositionId({ triggerId, occurrenceKey }: EventOccurrence, reasonCode?: string): string {
    const id = `${triggerId}:${occurrenceKey}`;
    return reasonCode === undefined ? id : `${id}:${reasonCode}`;
}

/** The first filter evaluation remains in History when its delivery repeats. */
export function filteredEventOccurrenceId({ triggerId, occurrenceKey }: EventOccurrence): string {
    return `filtered:${triggerId}:${occurrenceKey}`;
}

export async function readEventOccurrenceDispositionsTx(tx: Tx, occurrences: readonly EventOccurrence[]): Promise<ReadonlyMap<string, string | null>> {
    const ids = occurrences.map(occurrence => ({
        id: eventOccurrenceDispositionId(occurrence),
        filteredId: filteredEventOccurrenceId(occurrence),
    }));
    const recorded = await readRecordedDispositionsTx(tx, ids.flatMap(({ id, filteredId }) => [id, filteredId]));
    for (const { id, filteredId } of ids) {
        if (recorded.delete(filteredId)) recorded.set(id, "filtered");
    }
    return recorded;
}

async function readRecordedDispositionsTx(tx: Tx, dispositionIds: readonly string[]): Promise<Map<string, string | null>> {
    const recorded = new Map<string, string | null>();
    for (const ids of portableQueryChunks({ values: dispositionIds, bindingsPerValue: 1 })) {
        const rows = await tx.automationTriggerDisposition.findMany({
            where: { id: { in: [...ids] } }, select: { id: true, reasonCode: true },
        });
        for (const row of rows) recorded.set(row.id, row.reasonCode);
    }
    return recorded;
}

/** Record each validated evaluation under the admission transaction's existing exclusive Account fence. */
export async function appendAutomationTriggerDispositionsInTx(tx: Tx, params: Readonly<{
    accountId: string;
    observedAt: Date;
    sourceMachineId?: string;
    entries: readonly AutomationTriggerDispositionWrite[];
}>): Promise<void> {
    const recorded = await readRecordedDispositionsTx(tx, params.entries.flatMap(entry => 'id' in entry && entry.id ? [entry.id] : []));
    const newEntries = params.entries.filter(entry => {
        if (!('id' in entry) || !entry.id) return true;
        if (recorded.has(entry.id)) return false;
        recorded.set(entry.id, entry.reasonCode ?? null);
        return true;
    });
    if (newEntries.length === 0) return;
    // A reason recorded on the trigger keeps the selected Team used for its invalidation.
    // A settlement supplied by the Run uses the Run's audience.
    const nonRunEntries = newEntries.filter(entry => 'disposition' in entry);
    const audiences = await readSharedWorkflowTriggerRecipientsInTx(tx, nonRunEntries.map(entry => entry.automationId));
    const audienceByAutomation = new Map(audiences.map(audience => [audience.automationId, audience]));
    for (const entries of portableQueryChunks({ values: newEntries, bindingsPerValue: 12 })) {
        await tx.automationTriggerDisposition.createMany({ data: entries.map(entry => ({
            ...('id' in entry ? { id: entry.id } : {}),
            automationId: entry.automationId,
            triggerId: entry.triggerId,
            observedAt: params.observedAt,
            disposition: 'disposition' in entry ? entry.disposition : null,
            reasonCode: 'reasonCode' in entry ? entry.reasonCode : null,
            filterRuleIndex: 'filterRuleIndex' in entry ? entry.filterRuleIndex : null,
            ...('missedIssueEvidenceEnvelope' in entry ? { missedIssueEvidenceEnvelope: entry.missedIssueEvidenceEnvelope } : {}),
            runId: 'runId' in entry ? entry.runId : null,
            sourceMachineId: 'disposition' in entry ? entry.sourceMachineId ?? params.sourceMachineId : null,
            sourceTeamId: 'disposition' in entry ? audienceByAutomation.get(entry.automationId)?.visibleTeamId : null,
        })) });
    }

    const table = id('AutomationTriggerDisposition');
    const triggerIds = [...new Set(newEntries.map(entry => entry.triggerId))];
    for (const ids of portableQueryChunks({ values: triggerIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        // A recovery marker remains the schedule's hold until it is saved. It can leave with ordinary History after that.
        await tx.$executeRaw(prismaRuntime.sql`
            DELETE FROM ${table}
            WHERE ${id('id')} IN (
                SELECT ranked.${id('id')} FROM (
                    SELECT d.${id('id')}, ROW_NUMBER() OVER (PARTITION BY d.${id('triggerId')}
                        ORDER BY d.${id('observedAt')} DESC, d.${id('id')} DESC) AS ${id('dispositionRank')}
                    FROM ${table} d
                    WHERE d.${id('triggerId')} IN (${prismaRuntime.join([...ids])})
                        AND NOT EXISTS (
                            SELECT 1 FROM ${id('Automation')} a
                            WHERE a.${id('id')} = d.${id('automationId')}
                                AND d.${id('reasonCode')} = ${RECOVERY_ROTATED_SCHEDULE_REASON}
                                AND d.${id('sourceMachineId')} IS NOT NULL
                                AND d.${id('observedAt')} >= a.${id('updatedAt')}
                        )
                ) AS ranked
                WHERE ranked.${id('dispositionRank')} > ${DEFAULT_MAX_TRIGGER_DISPOSITIONS_PER_TRIGGER_V1}
            )
        `);
    }

    // Linked evaluations wake through their Run. Non-run outcomes otherwise have no publisher.
    const changes = new Map(nonRunEntries.map(entry => [buildAutomationTriggerDispositionChangeEntityIdV1(entry.triggerId),
        audienceByAutomation.get(entry.automationId)?.recipients ?? [params.accountId]]));
    await markAccountProjectionChanges(tx, 'automation', changes);
}

/**
 * Notes on each schedule kept with this sign-in on another person's computer that Restricted access is what ends it, so
 * Full access may start it again. A schedule saved before the sign-in was made had lost an earlier one and keeps its own reason.
 */
export async function noteRestrictedSchedulesInTx(tx: Tx, params: Readonly<{ accountId: string; machineId: string; signInId: string }>): Promise<void> {
    const { createdAt } = await tx.accountSignIn.findUniqueOrThrow({ where: { id: params.signInId }, select: { createdAt: true } });
    const triggers = await tx.automationTrigger.findMany({
        where: { kind: 'schedule', enabled: true, deletedAt: null, automation: { accountId: params.accountId, enabled: true, deletedAt: null,
            updatedAt: { gte: createdAt }, armedWorkflowGrant: { equals: prismaRuntime.DbNull }, assignments: { some: { machineId: params.machineId, enabled: true } } } },
        select: { id: true, automationId: true },
    });
    await appendAutomationTriggerDispositionsInTx(tx, { accountId: params.accountId, observedAt: new Date(), sourceMachineId: params.machineId,
        entries: triggers.map(({ id: triggerId, automationId }) => ({ automationId, triggerId,
            disposition: 'source_unavailable' as const, reasonCode: MACHINE_RESTRICTED_TRIGGER_REASON_V1 })) });
}

/** Read dates of recovery holds only for schedules whose kept sign-in admission has already failed. */
export async function readRecoveryRotatedScheduleSignInsInTx(tx: Tx, triggerIds: readonly string[]): Promise<ReadonlyMap<
    string, ReadonlyMap<string, Date>
>> {
    const byTrigger = new Map<string, Map<string, Date>>();
    for (const ids of portableQueryChunks({ values: [...new Set(triggerIds)], bindingsPerValue: 1, fixedBindings: 2 })) {
        const rows = await tx.automationTriggerDisposition.groupBy({
            by: ['triggerId', 'sourceMachineId'],
            where: { triggerId: { in: [...ids] }, reasonCode: RECOVERY_ROTATED_SCHEDULE_REASON, sourceMachineId: { not: null } },
            _max: { observedAt: true },
        });
        for (const { triggerId, sourceMachineId, _max } of rows) {
            if (sourceMachineId === null || _max.observedAt === null) continue;
            const byMachine = byTrigger.get(triggerId) ?? new Map<string, Date>();
            byMachine.set(sourceMachineId, _max.observedAt);
            byTrigger.set(triggerId, byMachine);
        }
    }
    return byTrigger;
}

type TriggerDispositionSelection = Readonly<{
    accountId: string;
    /** The Workflow Run reader's authorized scope, with `r` as the AutomationRun alias. */
    visibleRunScope?: Prisma.Sql;
    machineId?: string;
    limit?: number;
}> & (Readonly<{ triggerId: string; automationId?: string; occurrenceKey?: string; visibleTriggerAudience?: Readonly<{ automationId: string; visibleTeamId: string }> }>
    | Readonly<{ triggerId?: undefined; automationId: string; occurrenceKey?: never; visibleTriggerAudience?: never }>);

type TriggerDispositionRow = Readonly<{
    id: string;
    automationId: string;
    triggerId: string;
    observedAt: Date | bigint | number;
    disposition: NonRunDisposition | null;
    reasonCode: string | null;
    filterRuleIndex: number | null;
    runId: string | null;
    runState: AutomationRunTerminalState | null;
    runErrorCode: string | null;
    encryptionMode: string;
}>;

/** Protected Account content: shared History audiences only receive the reason projection. */
export async function readAutomationMissedIssueEvidence(
    tx: Pick<Tx, '$queryRaw'>,
    params: Readonly<{ accountId: string; automationId: string; dispositionId: string }>,
) {
    const [row] = await tx.$queryRaw<{
        missedIssueEvidenceEnvelope: string | null;
        encryptionMode: string;
    }[]>(prismaRuntime.sql`
        SELECT d.${id('missedIssueEvidenceEnvelope')}, o.${id('encryptionMode')}
        FROM ${id('AutomationTriggerDisposition')} d
        JOIN ${id('Automation')} a ON a.${id('id')} = d.${id('automationId')}
        JOIN ${id('Account')} o ON o.${id('id')} = a.${id('accountId')}
        WHERE d.${id('id')} = ${params.dispositionId}
            AND d.${id('automationId')} = ${params.automationId}
            AND o.${id('id')} = ${params.accountId}
    `);
    if (row?.missedIssueEvidenceEnvelope == null || (row.encryptionMode !== 'plain' && row.encryptionMode !== 'e2ee')) {
        return null;
    }
    const result = validateAutomationStoredContentEnvelopeOuterForMode({
        raw: row.missedIssueEvidenceEnvelope, mode: row.encryptionMode,
    });
    if (result.kind !== 'available') return null;
    if (result.envelope.t === 'encrypted') return result.envelope;
    const evidence = AutomationMissedIssueEvidenceV1Schema.safeParse(result.envelope.v);
    return evidence.success ? { t: 'plain' as const, v: evidence.data } : null;
}

/** Read the bounded window and project current settlement in one content-free database query. */
export async function listAutomationTriggerDispositionsInSnapshot(
    tx: Pick<Tx, '$queryRaw'>,
    params: TriggerDispositionSelection,
): Promise<AutomationTriggerDispositionEntryV1[]> {
    const { sql, empty } = prismaRuntime;
    const ownerScope = sql`a.${id('accountId')} = ${params.accountId}`;
    const audience = params.visibleTriggerAudience;
    const machineId = params.machineId;
    const nonRunScope = audience === undefined ? ownerScope
        : sql`(${ownerScope} OR (
            d.${id('automationId')} = ${audience.automationId}
            AND (d.${id('sourceTeamId')} = ${audience.visibleTeamId}
                ${machineId === undefined ? sql`OR d.${id('sourceTeamId')} IS NULL` : empty})
        ))`;
    const runScope = params.visibleRunScope ?? sql`r.${id('accountId')} = ${params.accountId}`;
    const nonRunMachineScope = machineId === undefined ? empty
        : sql`AND d.${id('sourceMachineId')} = ${machineId}`;
    const runMachineScope = machineId === undefined ? empty
        : sql`AND EXISTS (
            SELECT 1 FROM ${id('AutomationRunAssignment')} assignment
            WHERE assignment.${id('runId')} = r.${id('id')} AND assignment.${id('machineId')} = ${machineId}
        )`;
    const triggerFilter = params.triggerId === undefined ? empty : sql`AND d.${id('triggerId')} = ${params.triggerId}`;
    const automationFilter = params.automationId === undefined ? empty : sql`AND d.${id('automationId')} = ${params.automationId}`;
    let occurrenceFilter = empty;
    if (params.triggerId !== undefined && params.occurrenceKey !== undefined) {
        const occurrence = { triggerId: params.triggerId, occurrenceKey: params.occurrenceKey };
        const occurrenceId = eventOccurrenceDispositionId(occurrence);
        const reasonPrefix = `${occurrenceId}:`;
        // MySQL disposition IDs use a case-insensitive collation; occurrence keys are case-sensitive.
        const dispositionId = getDbProviderFromEnv(process.env, 'postgres') === 'mysql'
            ? sql`CAST(d.${id('id')} AS BINARY)` : sql`d.${id('id')}`;
        occurrenceFilter = sql`AND (
            ${dispositionId} IN (${occurrenceId}, ${filteredEventOccurrenceId(occurrence)})
            OR substr(${dispositionId}, 1, length(${reasonPrefix})) = ${reasonPrefix}
            OR r.${id('occurrenceKey')} = ${occurrence.occurrenceKey}
        )`;
    }
    const terminal = workflowRunSqlEnumList('AutomationRunState', AUTOMATION_RUN_TERMINAL_STATES);
    const limit = Math.max(1, Math.min(params.limit ?? DEFAULT_MAX_TRIGGER_DISPOSITIONS_PER_TRIGGER_V1,
        DEFAULT_MAX_TRIGGER_DISPOSITIONS_PER_TRIGGER_V1));
    const rows = await tx.$queryRaw<TriggerDispositionRow[]>(sql`
        SELECT d.${id('id')}, d.${id('automationId')}, d.${id('triggerId')}, d.${id('observedAt')},
            d.${id('disposition')}, d.${id('reasonCode')}, d.${id('filterRuleIndex')}, r.${id('id')} AS ${id('runId')},
            r.${id('state')} AS ${id('runState')}, r.${id('errorCode')} AS ${id('runErrorCode')},
            o.${id('encryptionMode')}
        FROM ${id('AutomationTriggerDisposition')} d
        JOIN ${id('Automation')} a ON a.${id('id')} = d.${id('automationId')}
        JOIN ${id('Account')} o ON o.${id('id')} = a.${id('accountId')}
        LEFT JOIN ${id('AutomationRun')} r ON r.${id('id')} = d.${id('runId')}
            AND r.${id('state')} IN (${terminal}) AND ${runScope} ${runMachineScope}
        WHERE ((d.${id('disposition')} IS NOT NULL AND ${nonRunScope} ${nonRunMachineScope})
            OR (d.${id('disposition')} IS NULL AND r.${id('id')} IS NOT NULL))
            ${triggerFilter} ${automationFilter} ${occurrenceFilter}
        ORDER BY d.${id('observedAt')} DESC, d.${id('id')} DESC
        LIMIT ${limit}
    `);
    return rows.map(row => {
        const disposition = row.disposition ?? (row.runState === 'succeeded' ? 'admitted_ran'
            : row.runState === 'cancelled' ? 'cancelled'
            : row.runState === 'skipped' || row.runState === 'missed' ? 'no_matching_event' : 'failed');
        const reasonCode = row.disposition !== null ? row.reasonCode
            : row.runState === 'succeeded' ? null : row.runErrorCode ?? row.runState;
        return {
            v: 1,
            id: row.id,
            automationId: row.automationId,
            triggerId: row.triggerId,
            observedAt: row.observedAt instanceof Date ? row.observedAt.getTime() : Number(row.observedAt),
            disposition,
            ...(row.runId === null ? {} : { runId: row.runId }),
            ...(reasonCode ? { reasonCode } : {}),
            ...(row.filterRuleIndex === null ? {} : { filterRuleIndex: row.filterRuleIndex }),
            contentLocked: row.encryptionMode !== 'plain',
        };
    });
}
