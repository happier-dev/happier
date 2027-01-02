import type { Prisma } from '@prisma/client';
import { WORKFLOW_RUN_PRESET_LIMIT_WAIT_V1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { Tx } from '@/storage/inTx';
import { resolveDbSqlDialect } from '@/config/databaseProvider';
import { AutomationRunState as StoredAutomationRunState, getDbProviderFromEnv, prismaRuntime } from '@/storage/prisma';
import { sqlTextSetSubquery } from '@/storage/storageSql';
import { workerLeaseExpiredWhere } from '@/app/workers/workerLeaseContract';
import { workflowRunSqlEnumList, workflowRunSqlEnumValue, workflowRunSqlIdentifier } from '@/app/workflows/workflowRunAttention';
import { automationRunWithoutExecutionWhere } from './automationPersistenceSelect';
import { AUTOMATION_RUN_RELEASED_STATES } from './automationTypes';

/** A vendor fetch may use only the exact, still-leased occurrence (due or Post now) admitted for its requester. */
export function activeScheduledAutomationOccurrenceWhere(binding: Readonly<{
    requesterAccountId: string;
    teamId: string | null;
    occurrenceId: string;
    jobId: string;
    attempt: number;
}>, now: Date): Prisma.AutomationRunWhereInput {
    return {
        id: binding.jobId,
        accountId: binding.requesterAccountId,
        cloudTeamId: binding.teamId,
        occurrenceKey: binding.occurrenceId,
        attempt: binding.attempt,
        OR: [
            { causeKind: 'trigger', causeTriggerKind: 'schedule' },
            { causeKind: 'manual', cloudJobKind: 'social_publish' },
        ],
        state: { in: ['claimed', 'running'] },
        leaseExpiresAt: { gt: now },
    };
}

export function runAssignmentClaimWhere(machineId: string): Prisma.AutomationRunAssignmentListRelationFilter {
    return { some: { machineId } };
}

const machineClaimStates = ['claimed', 'running'] as const;
const pendingPauseState = 'pause_requested';

export const automationRunLeasedClaimStates = [...machineClaimStates, pendingPauseState] as const;
export const automationRunClaimCandidateStates = ['queued', ...automationRunLeasedClaimStates] as const;

export function automationRunClaimCandidateStateWhere(): Pick<Prisma.AutomationRunWhereInput, 'state'> {
    return { state: { in: [...automationRunClaimCandidateStates] } };
}

export function occupiesAutomationRuleSlot(state: string, custody: string | null): boolean {
    return machineClaimStates.some(claimState => claimState === state)
        || (state === pendingPauseState && custody === 'pending');
}

export function buildAutomationRuleOccupancyWhere(
    accountId: string,
    automationId: string,
): Prisma.AutomationRunWhereInput {
    return {
        accountId,
        automationId,
        OR: [
            { state: { in: [...machineClaimStates] } },
            { state: pendingPauseState, workflowCustodyState: 'pending' },
        ],
    };
}

export function leasedAutomationRunClaimStateWhere(): Prisma.AutomationRunWhereInput {
    return {
        OR: [
            { state: { in: [...machineClaimStates] } },
            { state: pendingPauseState, workflowCustodyState: 'pending' },
        ],
    };
}

/** SQL form of the leased-state predicate, with AutomationRun aliased as r. */
export function leasedAutomationRunClaimStateSql(): Prisma.Sql {
    const id = workflowRunSqlIdentifier;
    return prismaRuntime.sql`(
        r.${id('state')} IN (${workflowRunSqlEnumList('AutomationRunState', machineClaimStates)})
        OR (r.${id('state')} = ${workflowRunSqlEnumValue('AutomationRunState', pendingPauseState)}
            AND r.${id('workflowCustodyState')} = ${workflowRunSqlEnumValue('WorkflowRunCustodyState', 'pending')})
    )`;
}

export function leasedAutomationRunClaimWhere(machineId: string): Prisma.AutomationRunWhereInput {
    return { assignments: runAssignmentClaimWhere(machineId), ...leasedAutomationRunClaimStateWhere() };
}

type ClaimExclusion = Readonly<{ kind: 'trigger' | 'rule' | 'run'; id: string }>;

/** A stopped Run whose computer has not yet ended what it left there. */
const stoppedButNotEnded = (id: typeof workflowRunSqlIdentifier) => prismaRuntime.sql`(o.${id('state')} = ${workflowRunSqlEnumValue('AutomationRunState', 'cancelled')}
    AND o.${id('workflowCustodyState')} = ${workflowRunSqlEnumValue('WorkflowRunCustodyState', 'pending')})`;
const excludedClaimRunStates = new Set<string>(['queued', ...AUTOMATION_RUN_RELEASED_STATES]);
const activeClaimExclusionStates = Object.values(StoredAutomationRunState).filter(
    state => !excludedClaimRunStates.has(state),
);

/** Read scoped-trigger, rule and preset computer occupancy together. A Run that goes on where it stopped waits while the
 * computer its preset gave it works for another Run, or still has to end one that was stopped while it was away. A Run a
 * person started on that computer isn't bound to it, and waits only for the latter. The claim transaction re-reads
 * after taking its existing Account publication lock, before changing a Run. */
export function automationRunClaimExclusionsCte(accountId: string, automationId?: string): Prisma.Sql {
    const id = workflowRunSqlIdentifier;
    return prismaRuntime.sql`
        admitted AS (
            SELECT r.${id('automationId')} AS rule_id, r.${id('triggerId')} AS trigger_id,
                a.${id('scopeSessionId')} AS scope_session_id, a.${id('maxConcurrentRuns')} AS run_cap,
                r.${id('state')} AS run_state,
                r.${id('workflowCustodyState')} AS custody_state
            FROM ${id('AutomationRun')} r JOIN ${id('Automation')} a ON a.${id('id')} = r.${id('automationId')}
            WHERE r.${id('accountId')} = ${accountId}
                ${automationId === undefined ? prismaRuntime.empty : prismaRuntime.sql`AND r.${id('automationId')} = ${automationId}`}
                AND r.${id('state')} IN (${workflowRunSqlEnumList('AutomationRunState', activeClaimExclusionStates)})
                AND (a.${id('maxConcurrentRuns')} IS NOT NULL
                    OR (a.${id('scopeSessionId')} IS NOT NULL AND r.${id('triggerId')} IS NOT NULL))
        ), claim_exclusions AS (
            SELECT 'trigger' AS kind, trigger_id AS id FROM admitted
                WHERE scope_session_id IS NOT NULL AND trigger_id IS NOT NULL GROUP BY trigger_id
            UNION ALL
            SELECT 'rule' AS kind, rule_id AS id FROM admitted
                WHERE run_cap IS NOT NULL AND (run_state IN (${workflowRunSqlEnumList('AutomationRunState', machineClaimStates)})
                    OR (run_state = ${workflowRunSqlEnumValue('AutomationRunState', pendingPauseState)} AND custody_state = ${workflowRunSqlEnumValue('WorkflowRunCustodyState', 'pending')}))
                GROUP BY rule_id, run_cap HAVING COUNT(*) >= run_cap
            UNION ALL
            SELECT 'run' AS kind, r.${id('id')} AS id
                FROM ${id('AutomationRun')} r JOIN ${id('ManagedMachine')} c ON c.${id('id')} = r.${id('managedCreationId')}
                WHERE r.${id('accountId')} = ${accountId}
                    AND r.${id('state')} = ${workflowRunSqlEnumValue('AutomationRunState', 'queued')}
                    AND (EXISTS (SELECT 1 FROM ${id('AutomationRun')} o WHERE o.${id('id')} = c.${id('admittedActionRequestId')}
                            AND o.${id('id')} <> r.${id('id')}
                            AND (o.${id('state')} IN (${workflowRunSqlEnumList('AutomationRunState', ['queued', ...activeClaimExclusionStates])}) OR ${stoppedButNotEnded(id)}))
                        OR EXISTS (SELECT 1 FROM ${id('AutomationRun')} o WHERE o.${id('accountId')} = r.${id('accountId')}
                            AND o.${id('managedCreationId')} = r.${id('managedCreationId')} AND o.${id('id')} <> r.${id('id')}
                            AND (o.${id('state')} IN (${workflowRunSqlEnumList('AutomationRunState', activeClaimExclusionStates)}) OR ${stoppedButNotEnded(id)})))
            UNION ALL
            SELECT 'run' AS kind, r.${id('id')} AS id
                FROM ${id('AutomationRun')} r JOIN ${id('AutomationRunAssignment')} a ON a.${id('runId')} = r.${id('id')}
                    JOIN ${id('ManagedMachine')} c ON c.${id('enrolledMachineId')} = a.${id('machineId')}
                WHERE r.${id('accountId')} = ${accountId} AND r.${id('managedCreationId')} IS NULL
                    AND r.${id('state')} = ${workflowRunSqlEnumValue('AutomationRunState', 'queued')}
                    AND EXISTS (SELECT 1 FROM ${id('AutomationRun')} o WHERE o.${id('accountId')} = r.${id('accountId')}
                        AND o.${id('managedCreationId')} = c.${id('id')} AND ${stoppedButNotEnded(id)})
        )`;
}

export type AutomationRunClaimEligibilityParams = Readonly<{
    accountId: string;
    automationId?: string;
    machineId: string;
    scope?: 'session_scoped' | 'workflow' | 'execution';
    /** Absent for a wake inventory: retain future due times and lease expiries. */
    now?: Date;
    admittedMachineInstallationId?: string | null;
    allowUnboundMachineAssignment?: boolean;
}>;

export function buildAutomationRunClaimEligibilityBaseWhere(
    params: Omit<AutomationRunClaimEligibilityParams, 'accountId'> & Readonly<{ accountId?: string }>,
    exclusions?: Readonly<{
        activeTriggerIds?: readonly string[];
        cappedRuleIds?: readonly string[];
        waitingRunIds?: readonly string[];
    }>,
): Prisma.AutomationRunWhereInput {
    const activeTriggerIds = exclusions?.activeTriggerIds ?? [];
    const cappedRuleIds = exclusions?.cappedRuleIds ?? [];
    const waitingRunIds = exclusions?.waitingRunIds ?? [];
    return {
        ...(params.accountId !== undefined ? { accountId: params.accountId } : {}),
        ...(params.admittedMachineInstallationId !== undefined ? { assignments: { some: {
            machineId: params.machineId,
            OR: [...(params.admittedMachineInstallationId
                ? [{ admittedMachineInstallationId: params.admittedMachineInstallationId }] : []),
                ...(params.allowUnboundMachineAssignment ? [{ admittedMachineInstallationId: null }] : [])],
        } } } : {}),
        ...(params.scope === 'session_scoped' ? { automation: { is: { scopeSessionId: { not: null } } } } : {}),
        ...(params.scope === 'workflow' ? { AND: [{ OR: [
            { workflowCustodyState: { not: null } },
            { workflowCustodyState: null, originKind: 'automation', ...automationRunWithoutExecutionWhere,
                OR: [{ causeKind: 'manual' }, { causeKind: 'trigger', causeTriggerKind: 'schedule' }] },
        ] }] } : {}),
        ...(params.now ? { dueAt: { lte: params.now } } : {}),
        OR: [
            { state: 'queued', assignments: runAssignmentClaimWhere(params.machineId),
                AND: [
                    ...(activeTriggerIds.length ? [{ OR: [{ triggerId: null }, { triggerId: { notIn: [...activeTriggerIds] } }] }] : []),
                    ...(cappedRuleIds.length ? [{ OR: [{ automationId: null }, { automationId: { notIn: [...cappedRuleIds] } }] }] : []),
                    ...(waitingRunIds.length ? [{ id: { notIn: [...waitingRunIds] } }] : []),
                ] },
            { ...leasedAutomationRunClaimWhere(params.machineId),
                ...(params.now ? { leaseExpiresAt: workerLeaseExpiredWhere(params.now) } : { leaseExpiresAt: { not: null } }) },
        ],
    };
}

export type AutomationRunClaimExclusions = Readonly<{
    activeTriggerIds: readonly string[];
    cappedRuleIds: readonly string[];
    waitingRunIds: readonly string[];
}>;

export type AutomationRunClaimEligibilityRead = Readonly<{
    where: Prisma.AutomationRunWhereInput;
    exclusions: AutomationRunClaimExclusions;
}>;

/**
 * Portable 3-dialect SQL predicate matching `buildAutomationRunClaimEligibilityBaseWhere`.
 * Expects `AutomationRunAssignment` aliased as `a` (filtered by `a.machineId = params.machineId`)
 * joined to `AutomationRun` aliased as `r` (`r.id = a.runId`).
 */
export function buildAutomationRunClaimEligibilitySqlPredicate(
    params: AutomationRunClaimEligibilityParams,
    exclusions?: Readonly<{
        activeTriggerIds?: readonly string[];
        cappedRuleIds?: readonly string[];
        waitingRunIds?: readonly string[];
    }>,
): Prisma.Sql {
    const id = workflowRunSqlIdentifier;
    const dialect = resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres'));
    const activeTriggerIds = exclusions?.activeTriggerIds ?? [];
    const cappedRuleIds = exclusions?.cappedRuleIds ?? [];
    const waitingRunIds = exclusions?.waitingRunIds ?? [];
    const predicates: Prisma.Sql[] = [
        prismaRuntime.sql`r.${id('accountId')} = ${params.accountId}`,
    ];
    if (params.admittedMachineInstallationId !== undefined) {
        const arms: Prisma.Sql[] = [];
        if (params.admittedMachineInstallationId) {
            arms.push(prismaRuntime.sql`a.${id('admittedMachineInstallationId')} = ${params.admittedMachineInstallationId}`);
        }
        if (params.allowUnboundMachineAssignment) {
            arms.push(prismaRuntime.sql`a.${id('admittedMachineInstallationId')} IS NULL`);
        }
        predicates.push(arms.length > 0 ? prismaRuntime.sql`(${prismaRuntime.join(arms, ' OR ')})` : prismaRuntime.sql`1 = 0`);
    }
    if (params.scope === 'session_scoped') {
        predicates.push(prismaRuntime.sql`EXISTS (SELECT 1 FROM ${id('Automation')} au WHERE au.${id('id')} = r.${id('automationId')} AND au.${id('scopeSessionId')} IS NOT NULL)`);
    }
    if (params.scope === 'workflow') {
        predicates.push(prismaRuntime.sql`(
            r.${id('workflowCustodyState')} IS NOT NULL
            OR (
                r.${id('workflowCustodyState')} IS NULL
                AND r.${id('originKind')} = 'automation'
                AND r.${id('state')} IN (${workflowRunSqlEnumList('AutomationRunState', ['queued', 'claimed'])})
                AND r.${id('startedAt')} IS NULL
                AND r.${id('finishedAt')} IS NULL
                AND r.${id('producedSessionId')} IS NULL
                AND r.${id('summaryCiphertext')} IS NULL
                AND r.${id('resultEnvelope')} IS NULL
                AND r.${id('executionAttempt')} = 0
                AND r.${id('executionDispatchCommittedAt')} IS NULL
                AND r.${id('executionNativeRunId')} IS NULL
                AND r.${id('executionNativeCallId')} IS NULL
                AND r.${id('executionNativeSidechainId')} IS NULL
                AND r.${id('workflowAcceptedSnapshotEnvelope')} IS NULL
                AND r.${id('workflowCheckpointEnvelope')} IS NULL
                AND NOT EXISTS (SELECT 1 FROM ${id('WorkflowRunInvocation')} wri WHERE wri.${id('runId')} = r.${id('id')})
                AND NOT EXISTS (SELECT 1 FROM ${id('AutomationRunEvent')} are WHERE are.${id('runId')} = r.${id('id')} AND are.${id('type')} = 'run_started')
                AND (r.${id('executionDispatchState')} IS NULL OR r.${id('executionDispatchState')} = 'notStarted')
                AND (r.${id('causeKind')} = 'manual' OR (r.${id('causeKind')} = 'trigger' AND r.${id('causeTriggerKind')} = 'schedule'))
            )
        )`);
    }
    if (params.now) {
        predicates.push(prismaRuntime.sql`r.${id('dueAt')} <= ${params.now}`);
    }
    const queuedConditions: Prisma.Sql[] = [
        prismaRuntime.sql`r.${id('state')} = ${workflowRunSqlEnumValue('AutomationRunState', 'queued')}`,
    ];
    if (activeTriggerIds.length > 0) {
        queuedConditions.push(prismaRuntime.sql`(r.${id('triggerId')} IS NULL OR r.${id('triggerId')} NOT IN (${sqlTextSetSubquery(dialect, activeTriggerIds, 'utf8mb4_unicode_ci')}))`);
    }
    if (cappedRuleIds.length > 0) {
        queuedConditions.push(prismaRuntime.sql`(r.${id('automationId')} IS NULL OR r.${id('automationId')} NOT IN (${sqlTextSetSubquery(dialect, cappedRuleIds, 'utf8mb4_unicode_ci')}))`);
    }
    if (waitingRunIds.length > 0) {
        queuedConditions.push(prismaRuntime.sql`r.${id('id')} NOT IN (${sqlTextSetSubquery(dialect, waitingRunIds, 'utf8mb4_unicode_ci')})`);
    }
    const leaseCondition = params.now
        ? prismaRuntime.sql`r.${id('leaseExpiresAt')} <= ${params.now}`
        : prismaRuntime.sql`r.${id('leaseExpiresAt')} IS NOT NULL`;
    predicates.push(prismaRuntime.sql`(
        (${prismaRuntime.join(queuedConditions, ' AND ')})
        OR (
            ${leasedAutomationRunClaimStateSql()}
            AND ${leaseCondition}
        )
    )`);
    return prismaRuntime.sql`(${prismaRuntime.join(predicates, ' AND ')})`;
}

export async function readAutomationRunClaimExclusionsInTx(
    tx: Pick<Tx, '$queryRaw'>,
    params: Pick<AutomationRunClaimEligibilityParams, 'accountId' | 'automationId'>,
): Promise<AutomationRunClaimExclusions> {
    const exclusions = await tx.$queryRaw<ClaimExclusion[]>(prismaRuntime.sql`
        WITH ${automationRunClaimExclusionsCte(params.accountId, params.automationId)} SELECT kind, id FROM claim_exclusions`);
    const idsOf = (kind: ClaimExclusion['kind']) => exclusions.filter(row => row.kind === kind).map(row => row.id);
    return { activeTriggerIds: idsOf('trigger'), cappedRuleIds: idsOf('rule'), waitingRunIds: idsOf('run') };
}

/** Says on a waiting Run on a preset's computer that this computer works for another Run, or still has to end one. Its claim takes that back. */
export async function setRunWaitForPresetComputerInTx(
    tx: Tx,
    run: Readonly<{ id: string; accountId: string }>,
): Promise<typeof WORKFLOW_RUN_PRESET_LIMIT_WAIT_V1 | null> {
    if (!(await readAutomationRunClaimExclusionsInTx(tx, { accountId: run.accountId })).waitingRunIds.includes(run.id)) return null;
    await tx.automationRun.updateMany({ where: { id: run.id, state: 'queued' }, data: { errorCode: WORKFLOW_RUN_PRESET_LIMIT_WAIT_V1 } });
    return WORKFLOW_RUN_PRESET_LIMIT_WAIT_V1;
}

/** One candidate owner serves immediate claims and their future deadline projection. */
export async function readAutomationRunClaimEligibilityInTx(
    tx: Pick<Tx, '$queryRaw'>,
    params: AutomationRunClaimEligibilityParams,
): Promise<AutomationRunClaimEligibilityRead> {
    const exclusions = await readAutomationRunClaimExclusionsInTx(tx, params);
    const where = buildAutomationRunClaimEligibilityBaseWhere(params, exclusions);
    return { where, exclusions };
}

export async function readAutomationRunClaimEligibilityWhereInTx(
    tx: Pick<Tx, '$queryRaw'>,
    params: AutomationRunClaimEligibilityParams,
): Promise<Prisma.AutomationRunWhereInput> {
    return (await readAutomationRunClaimEligibilityInTx(tx, params)).where;
}
