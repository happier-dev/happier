import type { Prisma } from '@prisma/client';
import type { Tx } from '@/storage/inTx';
import { resolveDbSqlDialect } from '@/config/databaseProvider';
import { AutomationRunState as StoredAutomationRunState, getDbProviderFromEnv, prismaRuntime } from '@/storage/prisma';
import { sqlTextSetSubquery } from '@/storage/storageSql';
import { workerLeaseExpiredWhere } from '@/app/workers/workerLeaseContract';
import { workflowRunSqlEnumList, workflowRunSqlEnumValue, workflowRunSqlIdentifier } from '@/app/workflows/workflowRunAttention';
import { automationRunWithoutExecutionWhere } from './automationPersistenceSelect';
import type { AutomationRecipeFeaturePolicy } from './automationRecipeFeaturePolicy';
import { AUTOMATION_RUN_TERMINAL_STATES } from './automationTypes';

/** A vendor fetch may use only the exact, still-leased scheduled occurrence admitted for its requester. */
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
        causeKind: 'trigger',
        causeTriggerKind: 'schedule',
        state: { in: ['claimed', 'running'] },
        leaseExpiresAt: { gt: now },
    };
}

export function runAssignmentClaimWhere(machineId: string): Prisma.AutomationRunAssignmentListRelationFilter {
    return { some: { machineId } };
}

const machineClaimStates = ['claimed', 'running'] as const;
const pendingPauseState = 'pause_requested';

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

export function leasedAutomationRunClaimWhere(machineId: string): Prisma.AutomationRunWhereInput {
    return {
        assignments: runAssignmentClaimWhere(machineId),
        OR: [
            { state: { in: [...machineClaimStates] } },
            { state: pendingPauseState, workflowCustodyState: 'pending' },
        ],
    };
}

type ClaimExclusion = Readonly<{ kind: 'trigger' | 'rule'; id: string }>;

const excludedClaimRunStates = new Set<string>(['queued', ...AUTOMATION_RUN_TERMINAL_STATES]);
const activeClaimExclusionStates = Object.values(StoredAutomationRunState).filter(
    state => !excludedClaimRunStates.has(state),
);

/** Read scoped-trigger and rule occupancy together. The claim transaction re-reads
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
        )`;
}

export type AutomationRunClaimEligibilityParams = Readonly<{
    accountId: string;
    automationId?: string;
    machineId: string;
    scope?: 'session_scoped' | 'workflow' | 'execution';
    recipeFeaturePolicy: AutomationRecipeFeaturePolicy;
    /** Absent for a wake inventory: retain future due times and lease expiries. */
    now?: Date;
    admittedMachineInstallationId?: string | null;
    allowUnboundMachineAssignment?: boolean;
}>;

export function buildAutomationRunClaimEligibilityBaseWhere(
    params: AutomationRunClaimEligibilityParams,
    exclusions?: Readonly<{
        activeTriggerIds?: readonly string[];
        cappedRuleIds?: readonly string[];
    }>,
): Prisma.AutomationRunWhereInput | null {
    if (params.scope === 'workflow' && !params.recipeFeaturePolicy.workflowsEnabled) return null;
    const activeTriggerIds = exclusions?.activeTriggerIds ?? [];
    const cappedRuleIds = exclusions?.cappedRuleIds ?? [];
    return {
        accountId: params.accountId,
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
        ...(!params.recipeFeaturePolicy.workflowsEnabled ? { workflowCustodyState: null } : {}),
        ...(params.now ? { dueAt: { lte: params.now } } : {}),
        OR: [
            { state: 'queued', assignments: runAssignmentClaimWhere(params.machineId),
                AND: [
                    ...(activeTriggerIds.length ? [{ OR: [{ triggerId: null }, { triggerId: { notIn: [...activeTriggerIds] } }] }] : []),
                    ...(cappedRuleIds.length ? [{ OR: [{ automationId: null }, { automationId: { notIn: [...cappedRuleIds] } }] }] : []),
                ] },
            { ...leasedAutomationRunClaimWhere(params.machineId),
                ...(params.now ? { leaseExpiresAt: workerLeaseExpiredWhere(params.now) } : { leaseExpiresAt: { not: null } }) },
        ],
    };
}

export type AutomationRunClaimExclusions = Readonly<{
    activeTriggerIds: readonly string[];
    cappedRuleIds: readonly string[];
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
    }>,
): Prisma.Sql | null {
    if (params.scope === 'workflow' && !params.recipeFeaturePolicy.workflowsEnabled) return null;
    const id = workflowRunSqlIdentifier;
    const dialect = resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres'));
    const activeTriggerIds = exclusions?.activeTriggerIds ?? [];
    const cappedRuleIds = exclusions?.cappedRuleIds ?? [];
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
    if (!params.recipeFeaturePolicy.workflowsEnabled) {
        predicates.push(prismaRuntime.sql`r.${id('workflowCustodyState')} IS NULL`);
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
    const leaseCondition = params.now
        ? prismaRuntime.sql`r.${id('leaseExpiresAt')} <= ${params.now}`
        : prismaRuntime.sql`r.${id('leaseExpiresAt')} IS NOT NULL`;
    predicates.push(prismaRuntime.sql`(
        (${prismaRuntime.join(queuedConditions, ' AND ')})
        OR (
            (
                r.${id('state')} IN (${workflowRunSqlEnumList('AutomationRunState', machineClaimStates)})
                OR (r.${id('state')} = ${workflowRunSqlEnumValue('AutomationRunState', pendingPauseState)} AND r.${id('workflowCustodyState')} = ${workflowRunSqlEnumValue('WorkflowRunCustodyState', 'pending')})
            )
            AND ${leaseCondition}
        )
    )`);
    return prismaRuntime.sql`(${prismaRuntime.join(predicates, ' AND ')})`;
}

/** One candidate owner serves immediate claims and their future deadline projection. */
export async function readAutomationRunClaimEligibilityInTx(
    tx: Pick<Tx, '$queryRaw'>,
    params: AutomationRunClaimEligibilityParams,
): Promise<AutomationRunClaimEligibilityRead | null> {
    if (params.scope === 'workflow' && !params.recipeFeaturePolicy.workflowsEnabled) return null;
    const exclusions = await tx.$queryRaw<ClaimExclusion[]>(prismaRuntime.sql`
        WITH ${automationRunClaimExclusionsCte(params.accountId, params.automationId)} SELECT kind, id FROM claim_exclusions`);
    const activeTriggerIds = exclusions.filter(row => row.kind === 'trigger').map(row => row.id);
    const cappedRuleIds = exclusions.filter(row => row.kind === 'rule').map(row => row.id);
    const where = buildAutomationRunClaimEligibilityBaseWhere(params, { activeTriggerIds, cappedRuleIds });
    if (where === null) return null;
    return { where, exclusions: { activeTriggerIds, cappedRuleIds } };
}

export async function readAutomationRunClaimEligibilityWhereInTx(
    tx: Pick<Tx, '$queryRaw'>,
    params: AutomationRunClaimEligibilityParams,
): Promise<Prisma.AutomationRunWhereInput | null> {
    return (await readAutomationRunClaimEligibilityInTx(tx, params))?.where ?? null;
}
