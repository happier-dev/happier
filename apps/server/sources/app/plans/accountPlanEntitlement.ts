import type { AccountLimitsV1, PlanDefinitionV1 } from '@happier-dev/protocol';
import type { HomeBillingEntitlementIssueV1 } from '@happier-dev/protocol/home/governance';
import { SERVER_MONITOR_ADD_ON_PACK_SIZE, type AlwaysOnAddOnV1, type AlwaysOnLimitFailureV1 } from '@happier-dev/protocol/plans/accountPlanV1';
import { CLOUD_TEAM_MEMBER_LIMITS } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import type { Prisma } from '@prisma/client';

import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { readManagedWakeTargetBindingsInTx } from '@/app/machines/managed/managedWakeBinding';
import { readHomeEffectiveEnv } from '@/app/features/catalog/serverFeatureGate';
import { readTransactionDatabaseTime } from '@/storage/transactionDatabaseTime';
import { log, warn } from '@/utils/logging/log';
import { storageSql } from '@/storage/storageSql';
import { configuredHomeMonitorSqlPredicate } from '@/app/workers/homeMonitorStorage';

import { isSandboxPlanSource, markAccountChangedForPlanInTx, markAccountsChangedForPlanInTx, SANDBOX_PLAN_SOURCES, writeAccountPlanStatesInTx, type AccountPlanStateWriteEntry } from './accountPlanState';

import {
    resolveAccountAllowances,
    resolveAccountPlan,
    isSelfHostedLimitTable,
    resolveLimitTable,
    resolveTeamPlanLimits,
    withTeamAnalyticsPoolLimit,
    UNLIMITED_ACCOUNT_LIMITS,
    type LimitTable,
    type ResolvedAccountAllowances,
    type ResolvedAllowance,
} from './accountLimits';
import { lockAlwaysOnCapacityInTx, readAccountPlanAddOnsInTx } from './accountPlanAddOns';
import { readPendingAlwaysOnAddOnChangesInTx } from './alwaysOnAddOnChange';
import { formatUtcUsagePeriod, formatUtcUsageWindow, MAX_HOSTED_USAGE_BUCKET_UNITS, readHostedUsageEffectiveLimitInTx,
    readHostedUsageGrantAmountsInTx, reserveHostedUsageBucketInTx, type HostedUsageBucketMetric } from './hostedUsageBucket';
import { readAlwaysOnMonthlyOffer } from './plansConfig';
import { resolveAccountQuotaOwner } from './accountQuotaOwner';
import { EFFECTIVE_TEAM_MEMBERSHIP_WHERE, SEATED_TEAM_ROLE_WHERE } from '@/app/teams/memberships/effectiveMembership';
import { countTeamRegisteredMachinesInTx, paidTeamGraceCutoff, readAccountEntitlementSqlRowsInTx,
    winningTeamAccountIdsSql } from './accountEntitlementSql';
import { acquireTeamMutationLockInTx } from '@/app/teams/actorContext';

export { formatUtcUsagePeriod, type HostedUsageBucketKey, type HostedUsageBucketMetric, type HostedUsageBucketRecord } from './hostedUsageBucket';

type ResolvedLimitTable = Extract<LimitTable, { ok: true }>;

function paidTeamWhere(endsAfter: Date): Prisma.TeamWhereInput {
    return {
        archivedAt: null,
        paidSeats: { gt: 0 },
        OR: [{ planEndsAt: null }, { planEndsAt: { gt: endsAfter } }],
    };
}

export type TeamLimitScalingDimension = 'personal' | 'workspace_base' | 'pooled_per_seat' | 'purchased_slot';

/**
 * Scaling for the configured Team tier. Cloud's registered Machine pool has its own scope.
 * - `personal`: per-Account allowance (never multiplied by `paidSeats`)
 * - `workspace_base`: per-Team workspace base allowance (never multiplied by `paidSeats`)
 * - `purchased_slot`: base workspace allowance + verified purchased slots/packs (never multiplied by `paidSeats`)
 * - `pooled_per_seat`: Team pool scaled linearly by `paidSeats`
 */
export const TEAM_LIMIT_SCALING_DIMENSION: Readonly<Record<keyof AccountLimitsV1, TeamLimitScalingDimension>> = Object.freeze({
    sessionRetentionDays: 'personal',
    subagentRetentionDays: 'personal',
    toolOutputRetentionDays: 'personal',
    pinnedSessions: 'personal',
    voiceMinutesPerMonth: 'personal',
    voiceConcurrentSessions: 'personal',
    cloudComputerHoursPerMonth: 'personal',
    hostedHomesMax: 'workspace_base',
    webhookDeliveriesPerMonth: 'workspace_base',
    serverMonitorProbesPerMonth: 'workspace_base',
    hostedAnalyticsEventsPerMonth: 'workspace_base',
    growthCrawlPagesPerMonth: 'workspace_base',
    growthGscSyncsPerMonth: 'workspace_base',
    growthSocialJobsPerMonth: 'workspace_base',
    includedManagedServers: 'purchased_slot',
    includedServerMonitors: 'purchased_slot',
    managedServers: 'purchased_slot',
    serverMonitors: 'purchased_slot',
    artifactStorageBytes: 'pooled_per_seat',
    automationConcurrentRuns: 'pooled_per_seat',
    registeredPersistentMachinesMax: 'personal',
    concurrentInteractiveRuns: 'pooled_per_seat',
    hostedIngressEventsPerMonth: 'pooled_per_seat',
});

const TEAM_POOLED_LIMIT_KEYS = (Object.keys(TEAM_LIMIT_SCALING_DIMENSION) as Array<keyof AccountLimitsV1>)
    .filter(key => TEAM_LIMIT_SCALING_DIMENSION[key] === 'pooled_per_seat');

function scaleTeamLimit(limit: number, seats: number): number {
    const scaled = limit * seats;
    return Number.isSafeInteger(scaled) ? scaled : Number.MAX_SAFE_INTEGER;
}

type RegisteredMachinePool = Readonly<{ teamId: string; table: ResolvedLimitTable; limit: number }>;
type TeamAccountPool = Readonly<{ teamId: string; table: ResolvedLimitTable; now: Date; limits: AccountLimitsV1 }>;

function resolveTeamAccountPool(
    table: ResolvedLimitTable,
    team: Readonly<{ id: string; paidSeats: number }>,
    resolved: Readonly<{ limits: AccountLimitsV1; graceEndsAt: Date | null }>,
    now: Date,
): TeamAccountPool | null {
    if (resolved.graceEndsAt !== null) return null;
    return { teamId: team.id, table, now, limits: poolTeamLimitsBySeats(resolved.limits, team.paidSeats) };
}

/** Cloud's machine registration allowance belongs to the active paid Team pool. */
function resolveRegisteredMachinePool(
    table: ResolvedLimitTable,
    team: Readonly<{ id: string; paidSeats: number }>,
    graceEndsAt: Date | null,
): RegisteredMachinePool | null {
    if (!table.cloudCatalog || graceEndsAt !== null) return null;
    return { teamId: team.id, table,
        limit: scaleTeamLimit(CLOUD_TEAM_MEMBER_LIMITS.registeredPersistentMachinesMax, team.paidSeats) };
}

export function countRegisteredPersistentMachinesInTx(
    tx: Tx, accountId: string, pool: RegisteredMachinePool | null, now: Date,
): Promise<number> {
    return pool
        ? countTeamRegisteredMachinesInTx(tx, pool.table, pool.teamId, now)
        : tx.machine.count({ where: { accountId, kind: 'persistent', revokedAt: null, replacedByMachineId: null } });
}

/** Count the admitted turns for the same Account or paid Team that owns their allowance. */
export async function countConcurrentInteractiveRunsInTx(tx: Tx, accountId: string, pool: TeamAccountPool | null): Promise<number> {
    const turn = { status: 'in_progress', workDepth: 0 } as const;
    if (!pool) return tx.sessionTurn.count({ where: { ...turn, session: { accountId } } });
    const { sql, identifier: id } = storageSql();
    const [row] = await tx.$queryRaw<Array<{ count: number | bigint }>>(sql.sql`
        SELECT COUNT(*) AS count
        FROM ${id('Session')} ownedSession
        JOIN ${id('SessionTurn')} run ON run.${id('sessionId')} = ownedSession.${id('id')}
        WHERE ownedSession.${id('accountId')} IN (${winningTeamAccountIdsSql(pool.table, pool.teamId, pool.now)})
          AND run.${id('status')} = ${turn.status} AND run.${id('workDepth')} = ${turn.workDepth}
    `);
    return Number(row.count);
}

/** Queued, claimed and running Automations occupy slots until they settle. */
export async function countConcurrentAutomationRunsInTx(tx: Tx, accountId: string, pool: TeamAccountPool | null): Promise<number> {
    const states = ['queued', 'claimed', 'running'] as const;
    if (!pool) return tx.automationRun.count({ where: { accountId, state: { in: [...states] } } });
    const { sql, identifier: id } = storageSql();
    const [row] = await tx.$queryRaw<Array<{ count: number | bigint }>>(sql.sql`
        SELECT COUNT(*) AS count
        FROM ${id('AutomationRun')} run
        WHERE run.${id('accountId')} IN (${winningTeamAccountIdsSql(pool.table, pool.teamId, pool.now)})
          AND run.${id('state')} IN (${sql.join([...states])})
    `);
    return Number(row.count);
}

/**
 * Applies per-seat pooling ONLY to `pooled_per_seat` limits (`artifactStorageBytes`,
 * `automationConcurrentRuns`, `concurrentInteractiveRuns`,
 * `hostedIngressEventsPerMonth`). `workspace_base` / `purchased_slot` limits (`hostedHomesMax`,
 * `includedManagedServers`, `includedServerMonitors`) and `personal` limits stay unmultiplied.
 */
export function poolTeamLimitsBySeats(limits: AccountLimitsV1, paidSeats: number): AccountLimitsV1 {
    const seats = Math.max(0, Math.floor(paidSeats));
    const pooled = { ...limits };
    for (const key of TEAM_POOLED_LIMIT_KEYS) {
        const limit = limits[key];
        if (typeof limit !== 'number') continue;
        pooled[key] = scaleTeamLimit(limit, seats);
    }
    return pooled;
}

function resolveWinningAccountEntitlement(
    row: Awaited<ReturnType<typeof readAccountEntitlementSqlRowsInTx>>[number],
    table: LimitTable,
    now: Date,
    options: Readonly<{ includeVoiceBilling?: boolean }> = {},
) {
    const account = { plan: row.plan, planSource: row.planSource, planEndsAt: row.planEndsAt,
        planRenews: row.planRenews, supporterRing: row.supporterRing,
        ...(options.includeVoiceBilling === false ? {} : { planVoiceBillingBlocked: row.planVoiceBillingBlocked }) };
    const resolved = resolveAccountPlan({ account, table, now });
    const personal = { account, resolved, planConfigAvailable: row.planConfigAvailable, team: null, teamPool: null, registeredMachinePool: null };
    if (!table.ok || !row.teamId || row.teamPaidSeats === null) return personal;
    const teamResolved = resolveTeamPlanLimits(table, row.teamPlanEndsAt, now);
    if (!teamResolved) return personal;
    const team = { id: row.teamId, paidSeats: row.teamPaidSeats, planEndsAt: row.teamPlanEndsAt,
        planCancellationScheduled: row.teamPlanCancellationScheduled ?? false,
        ...(options.includeVoiceBilling === false ? {} : {
            planVoiceBillingBlocked: row.teamPlanVoiceBillingBlocked ?? false,
        }) };
    const registeredMachinePool = resolveRegisteredMachinePool(table, team, teamResolved.graceEndsAt);
    const teamPool = resolveTeamAccountPool(table, team, teamResolved, now);
    return {
        ...personal, team, teamPool, registeredMachinePool,
        resolved: teamPool ? {
            ...teamResolved,
            limits: {
                ...teamResolved.limits,
                concurrentInteractiveRuns: teamPool.limits.concurrentInteractiveRuns,
                automationConcurrentRuns: teamPool.limits.automationConcurrentRuns,
                hostedIngressEventsPerMonth: teamPool.limits.hostedIngressEventsPerMonth,
                ...(registeredMachinePool && { registeredPersistentMachinesMax: registeredMachinePool.limit }),
            },
        } : teamResolved,
    };
}

/** Batched entitlement read through the same SQL winner and resolver as single-Account reads. */
export async function readAccountPlanEntitlementsInTx(
    tx: Tx,
    accountIds: readonly string[],
    table: LimitTable,
    now: Date,
    options: Readonly<{ includeVoiceBilling?: boolean }> = {},
): Promise<ReadonlyMap<string, ReturnType<typeof resolveWinningAccountEntitlement>>> {
    const uniqueAccountIds = [...new Set(accountIds)];
    const entitlements = new Map<string, ReturnType<typeof resolveWinningAccountEntitlement>>();
    if (uniqueAccountIds.length === 0) return entitlements;
    // Account entitlement SQL also binds the configured plans for the stored plan availability projection.
    const fixedBindings = 64 + (table.ok ? table.planOrder.length * 5 : 0);
    for (const chunk of portableQueryChunks({ values: uniqueAccountIds, bindingsPerValue: 1, fixedBindings })) {
        const rows = await readAccountEntitlementSqlRowsInTx(tx, {
            table,
            now,
            accountIds: [...chunk],
            take: chunk.length,
        });
        for (const row of rows) {
            entitlements.set(row.accountId, resolveWinningAccountEntitlement(row, table, now, options));
        }
    }
    return entitlements;
}

export async function readAccountPlanEntitlementInTx(tx: Tx, accountId: string, table: LimitTable, now: Date,
    options: Readonly<{ includeVoiceBilling?: boolean }> = {},
) {
    const [row] = await readAccountEntitlementSqlRowsInTx(tx, { table, now, accountId, take: 1 });
    if (!row) return null;
    return resolveWinningAccountEntitlement(row, table, now, options);
}

/** One Account-keyset SELECT with the same winning Team rule as the individual entitlement read. */
export async function readAccountEntitlementPageInTx(tx: Tx, input: Readonly<{
    env: NodeJS.ProcessEnv;
    now: Date;
    afterAccountId?: string;
    take: number;
    planId?: string;
    accountIds?: readonly string[];
    source?: string;
    nearLimit?: boolean;
    billingQueueIssueAccountIds?: readonly string[];
    billingQueueEntitlementIssue?: HomeBillingEntitlementIssueV1;
    includeNearLimit?: boolean;
}>): Promise<Array<{ accountId: string; ownerKind: 'account' | 'team'; ownerId: string;
    inGrace: boolean; graceEndsAt: Date | null; planConfigAvailable: boolean;
    effectivePlanId: string | null; effectivePlanSource: string | null; effectivePlanEndsAt: Date | null;
    nearLimit: boolean }>> {
    const table = resolveLimitTable(input.env, input.now);
    if (!table.ok) throw new Error(table.error);
    const rows = await readAccountEntitlementSqlRowsInTx(tx, { table, ...input });
    return rows.map(row => {
        const personal = resolveAccountPlan({ account: {
            plan: row.plan, planSource: row.planSource, planEndsAt: row.planEndsAt,
        }, table, now: input.now });
        const winner = row.teamId ? resolveTeamPlanLimits(table, row.teamPlanEndsAt, input.now) ?? personal : personal;
        const inGrace = winner.graceEndsAt !== null;
        const quotaTeamId = inGrace ? null : row.teamId;
        return { accountId: row.accountId, ownerKind: quotaTeamId ? 'team' as const : 'account' as const,
            ownerId: quotaTeamId ?? row.accountId,
            inGrace, graceEndsAt: winner.graceEndsAt,
            planConfigAvailable: row.planConfigAvailable,
            effectivePlanId: row.effectivePlanId, effectivePlanSource: row.effectivePlanSource,
            effectivePlanEndsAt: row.effectivePlanEndsAt, nearLimit: row.nearLimit };
    });
}

async function readHostedBaseEntitlementInTx(
    tx: Tx,
    accountId: string,
    table: ResolvedLimitTable,
    now: Date,
    options: Readonly<{ includeVoiceBilling?: boolean }>,
) {
    const entitlement = await readAccountPlanEntitlementInTx(tx, accountId, table, now, options);
    if (!entitlement) return { ok: false, error: 'account_not_found' } as const;
    if (!entitlement.planConfigAvailable) {
        return { ok: false, error: 'plan_config_unavailable' } as const;
    }
    return { ok: true, ...entitlement } as const;
}

export async function readAccountLimitsInTx(tx: Tx, accountId: string, env: NodeJS.ProcessEnv, now = new Date()) {
    const table = resolveLimitTable(env);
    const result = await readAccountPlanEntitlementInTx(tx, accountId, table, now, { includeVoiceBilling: false });
    return result?.resolved.limits ?? UNLIMITED_ACCOUNT_LIMITS;
}

const MANAGED_SERVER_ENROLLMENT_PREFIX = 'deployment.managed-server-enrollment.v1:';
const managedServerEnrollmentPrefix = (accountId: string) => `${MANAGED_SERVER_ENROLLMENT_PREFIX}${accountId}:`;

export function managedServerEnrollmentKey(accountId: string, machineId: string): string {
    return `${managedServerEnrollmentPrefix(accountId)}${machineId}`;
}

export async function clearManagedServerEnrollmentsInTx(tx: Tx, accountId: string): Promise<void> {
    await tx.machineRepairCredential.deleteMany({ where: { machine: { accountId } } });
    await tx.simpleCache.deleteMany({ where: { key: { startsWith: managedServerEnrollmentPrefix(accountId) } } });
}

function managedServerEnrollmentRows(accountScope: Prisma.Sql, accountId: Prisma.Sql) {
    const { sql, identifier: id, mysql } = storageSql();
    const enrollmentKey = mysql
        ? sql.sql`CONCAT(${MANAGED_SERVER_ENROLLMENT_PREFIX}, ${accountId}, ':', machine.${id('id')})`
        : sql.sql`${MANAGED_SERVER_ENROLLMENT_PREFIX} || ${accountId} || ':' || machine.${id('id')}`;
    const enrolled = sql.sql`enrollment.${id('key')} IS NOT NULL`;
    const scope = sql.sql`
        FROM ${id('Machine')} machine
        LEFT JOIN ${id('SimpleCache')} enrollment ON enrollment.${id('key')} = (${enrollmentKey})
        WHERE ${accountScope} AND machine.${id('kind')} = 'persistent'
          AND machine.${id('revokedAt')} IS NULL AND machine.${id('replacedByMachineId')} IS NULL
    `;
    return { scope, enrolled };
}

export async function* listInactiveManagedServerEnrollmentMachines(store: Pick<Tx, '$queryRaw'>, value: string, pageSize: number) {
    const { sql, identifier: id } = storageSql();
    let afterId: string | undefined;
    while (true) {
        const { scope } = managedServerEnrollmentRows(sql.sql`enrollment.${id('value')} = ${value}
            AND machine.${id('active')} = false
            ${afterId === undefined ? sql.empty : sql.sql`AND machine.${id('id')} > ${afterId}`}`, sql.sql`machine.${id('accountId')}`);
        const rows: Array<{ id: string; accountId: string; lastActiveAt: Date }> = await store.$queryRaw(sql.sql`
            SELECT machine.${id('id')}, machine.${id('accountId')}, machine.${id('lastActiveAt')}
            ${scope}
            ORDER BY machine.${id('id')}
            LIMIT ${pageSize}
        `);
        yield* rows;
        if (rows.length < pageSize) return;
        afterId = rows[rows.length - 1]!.id;
    }
}

function accountManagedServerEnrollmentRows(accountId: string) {
    const { sql, identifier: id } = storageSql();
    return { sql, id, ...managedServerEnrollmentRows(sql.sql`machine.${id('accountId')} = ${accountId}`, sql.sql`${accountId}`) };
}

export async function readAccountManagedServerEnrollmentsInTx(tx: Tx, accountId: string) {
    const { sql, id, scope, enrolled } = accountManagedServerEnrollmentRows(accountId);
    const rows = await tx.$queryRaw<{ machineId: string }[]>(sql.sql`
        SELECT machine.${id('id')} AS ${id('machineId')}
        ${scope} AND ${enrolled} ORDER BY machine.${id('id')}
    `);
    const bindings = await readManagedWakeTargetBindingsInTx(tx, rows.map(({ machineId }) => ({
        actorAccountId: accountId, machineId,
    })));
    return rows.map(({ machineId }, index) => ({ machineId, canControlPower: bindings[index]?.canControlPower === true }));
}

/** Count distinct Machines with active enrollment, independent of their DeploymentEnvironments. */
export function countAccountManagedServersInTx(tx: Tx, accountId: string): Promise<number>;
export function countAccountManagedServersInTx(tx: Tx, accountId: string, enrollingMachineIds: readonly string[]):
    Promise<{ current: number; projected: number }>;
export async function countAccountManagedServersInTx(tx: Tx, accountId: string, enrollingMachineIds?: readonly string[]) {
    const { sql, id, scope, enrolled } = accountManagedServerEnrollmentRows(accountId);
    const uniqueEnrolling = enrollingMachineIds ? [...new Set(enrollingMachineIds)] : undefined;
    const enrollingChunks = uniqueEnrolling && uniqueEnrolling.length > 0
        ? portableQueryChunks({ values: uniqueEnrolling, bindingsPerValue: 1, fixedBindings: 6 })
        : [];
    if (!uniqueEnrolling || enrollingChunks.length <= 1) {
        const projected = enrollingChunks.length === 1
            ? sql.sql`${enrolled} OR machine.${id('id')} IN (${sql.join([...enrollingChunks[0]!])})` : enrolled;
        const rows = await tx.$queryRaw<{ current: bigint | number; projected: bigint | number }[]>(sql.sql`
            SELECT COUNT(DISTINCT CASE WHEN ${enrolled} THEN machine.${id('id')} END) AS ${id('current')}
                ${uniqueEnrolling ? sql.sql`, COUNT(DISTINCT CASE WHEN ${projected} THEN machine.${id('id')} END) AS ${id('projected')}` : sql.sql``}
            ${scope}
        `);
        const count = Number(rows[0]?.current ?? 0);
        return uniqueEnrolling ? { current: count, projected: Number(rows[0]?.projected ?? 0) } : count;
    }
    const currentRows = await tx.$queryRaw<{ current: bigint | number }[]>(sql.sql`
        SELECT COUNT(DISTINCT CASE WHEN ${enrolled} THEN machine.${id('id')} END) AS ${id('current')}
        ${scope}
    `);
    const current = Number(currentRows[0]?.current ?? 0);
    let newlyEnrolling = 0;
    for (const chunk of enrollingChunks) {
        const extraRows = await tx.$queryRaw<{ extra: bigint | number }[]>(sql.sql`
            SELECT COUNT(DISTINCT machine.${id('id')}) AS ${id('extra')}
            ${scope} AND NOT (${enrolled}) AND machine.${id('id')} IN (${sql.join([...chunk])})
        `);
        newlyEnrolling += Number(extraRows[0]?.extra ?? 0);
    }
    return { current, projected: current + newlyEnrolling };
}

/** Count the same enrolled persistent Machines for one bounded Account page. */
export async function countAccountsManagedServersInTx(tx: Tx, accountIds: readonly string[]): Promise<ReadonlyMap<string, number>> {
    const uniqueAccountIds = [...new Set(accountIds)];
    if (uniqueAccountIds.length === 0) return new Map();
    const { sql, identifier: id } = storageSql();
    const accountId = sql.sql`machine.${id('accountId')}`;
    const counts = new Map<string, number>();
    for (const chunk of portableQueryChunks({ values: uniqueAccountIds, bindingsPerValue: 1, fixedBindings: 4 })) {
        const { scope, enrolled } = managedServerEnrollmentRows(sql.sql`${accountId} IN (${sql.join([...chunk])})`, accountId);
        const rows = await tx.$queryRaw<{ accountId: string; current: bigint | number }[]>(sql.sql`
            SELECT ${accountId} AS ${id('accountId')}, COUNT(DISTINCT machine.${id('id')}) AS ${id('current')}
            ${scope} AND ${enrolled}
            GROUP BY ${accountId}`);
        for (const row of rows) counts.set(row.accountId, Number(row.current));
    }
    return counts;
}

export async function countAccountServerMonitorsInTx(tx: Tx, accountId: string): Promise<number> {
    return (await countAccountsServerMonitorsInTx(tx, [accountId])).get(accountId) ?? 0;
}

/** Only a daemon target or a saved Machine service subject can draw on that Machine's enrollment. */
function includedHomeMonitorSql(accountId: Prisma.Sql, envelope: Prisma.Sql) {
    const { sql, identifier: id, dialect } = storageSql();
    const field = (...path: string[]) => {
        if (dialect === 'postgres') {
            return sql.sql`(CASE WHEN ${envelope} IS JSON OBJECT THEN CAST(${envelope} AS jsonb) END #>> ${`{${path.join(',')}}`}::text[])`;
        }
        const jsonPath = `$.${path.join('.')}`;
        return dialect === 'mysql'
            ? sql.sql`CASE WHEN JSON_VALID(${envelope}) THEN JSON_UNQUOTE(JSON_EXTRACT(${envelope}, ${jsonPath})) END`
            : sql.sql`CASE WHEN json_valid(${envelope}) THEN json_extract(${envelope}, ${jsonPath}) END`;
    };
    const { scope, enrolled } = managedServerEnrollmentRows(sql.sql`machine.${id('accountId')} = ${accountId}`, accountId);
    return sql.sql`EXISTS (
        SELECT 1 ${scope} AND ${enrolled} AND machine.${id('id')} IN (
            CASE WHEN ${field('definition', 'kind')} = 'daemon_offline' THEN ${field('definition', 'target', 'machineId')} END,
            CASE WHEN ${field('subject', 'kind')} = 'machineService' THEN ${field('subject', 'machineId')} END
        )
    )`;
}

function standaloneHomeMonitorPredicate() {
    const { sql, identifier: id } = storageSql();
    return sql.sql`automation.${id('deletedAt')} IS NULL AND ${configuredHomeMonitorSqlPredicate()}
        AND NOT ${includedHomeMonitorSql(sql.sql`automation.${id('accountId')}`, sql.sql`trigger_row.${id('definitionEnvelope')}`)}`;
}

function homeMonitorRowsSql() {
    const { sql, identifier: id } = storageSql();
    return sql.sql`FROM ${id('AutomationTrigger')} trigger_row
        JOIN ${id('Automation')} automation ON automation.${id('id')} = trigger_row.${id('automationId')}`;
}

/** Read the standalone usage only when the proposed placement adds a standalone check. */
export async function readHomeMonitorPlacementUsageInTx(tx: Tx, accountId: string, nextEnvelope: string,
    currentStandaloneCandidate: { envelope: string | null } | null): Promise<number | null> {
    const { sql, identifier: id, dialect } = storageSql();
    const envelopeParam = (raw: string | null) => dialect === 'postgres' ? sql.sql`${raw}::text` : sql.sql`${raw}`;
    const account = sql.sql`${accountId}`;
    const alreadyCounts = currentStandaloneCandidate
        ? sql.sql`OR NOT ${includedHomeMonitorSql(account, envelopeParam(currentStandaloneCandidate.envelope))}`
        : sql.empty;
    const rows = await tx.$queryRaw<{ current: bigint | number | null }[]>(sql.sql`
        SELECT CASE WHEN ${includedHomeMonitorSql(account, envelopeParam(nextEnvelope))} ${alreadyCounts} THEN NULL
            ELSE (SELECT COUNT(*) ${homeMonitorRowsSql()}
                WHERE automation.${id('accountId')} = ${accountId} AND ${standaloneHomeMonitorPredicate()})
        END AS ${id('current')}`);
    const current = rows[0]?.current;
    return current == null ? null : Number(current);
}

/** Count standalone Home monitors for the Account and Plans impact views. */
export async function countAccountsServerMonitorsInTx(tx: Tx, accountIds: readonly string[]): Promise<ReadonlyMap<string, number>> {
    const uniqueAccountIds = [...new Set(accountIds)];
    const counts = new Map<string, number>();
    if (uniqueAccountIds.length === 0) return counts;
    const { sql, identifier: id } = storageSql();
    const monitor = standaloneHomeMonitorPredicate();
    for (const chunk of portableQueryChunks({ values: uniqueAccountIds, bindingsPerValue: 1,
        fixedBindings: monitor.values.length })) {
        const rows = await tx.$queryRaw<{ accountId: string; current: bigint | number }[]>(sql.sql`
            SELECT automation.${id('accountId')} AS ${id('accountId')}, COUNT(*) AS ${id('current')}
            ${homeMonitorRowsSql()}
            WHERE automation.${id('accountId')} IN (${sql.join([...chunk])}) AND ${monitor}
            GROUP BY automation.${id('accountId')}`);
        for (const row of rows) counts.set(row.accountId, Number(row.current));
    }
    return counts;
}

export function resolveAlwaysOnPlan(table: ResolvedLimitTable, plan: PlanDefinitionV1 | null, graceEndsAt: Date | null = null) {
    const selfHosted = isSelfHostedLimitTable(table);
    const monthlyOffer = readAlwaysOnMonthlyOffer(table.config);
    const active = monthlyOffer !== null && plan?.id === monthlyOffer.plan.id && graceEndsAt === null;
    return { selfHosted, monthlyOffer, status: selfHosted ? 'included' as const : active ? 'active' as const : 'available' as const };
}

/**
 * Whether the plan that carries this person's paid Always-On extras, their own or a Team seat's, goes on. When it is set
 * to renew, a passed end only means the renewal isn't confirmed yet: the extras stay, although they give no capacity meanwhile.
 */
export async function hasActiveAlwaysOnPlanInTx(tx: Tx, accountId: string, table: ResolvedLimitTable, now: Date): Promise<boolean> {
    const entitlement = await readAccountPlanEntitlementInTx(tx, accountId, table, now, { includeVoiceBilling: false });
    if (!entitlement) return false;
    const { account, resolved, team } = entitlement;
    const renews = team ? !team.planCancellationScheduled : account.planRenews;
    return resolveAlwaysOnPlan(table, resolved.plan, renews ? null : resolved.graceEndsAt).status === 'active';
}

function hasHostedSharedAppEntitlement(table: ResolvedLimitTable, resolved: {
    plan: PlanDefinitionV1 | null; graceEndsAt: Date | null;
}): boolean {
    return resolveAlwaysOnPlan(table, resolved.plan, resolved.graceEndsAt).status !== 'available';
}

/** Decide shared-app eligibility before OAuth and at new-event admission. */
export async function readHostedSharedAppEligibilityInTx(tx: Tx, accountId: string, env: NodeJS.ProcessEnv, now = new Date()):
    Promise<'plan_config_unavailable' | 'always_on_required' | null> {
    const table = resolveLimitTable(env);
    if (!table.ok) return 'plan_config_unavailable';
    if (table.plans.size === 0) return null;
    const entitlement = await readHostedBaseEntitlementInTx(tx, accountId, table, now, { includeVoiceBilling: false });
    if (!entitlement.ok) return 'plan_config_unavailable';
    return hasHostedSharedAppEntitlement(table, entitlement.resolved) ? null : 'always_on_required';
}

/** Effective Always-On quotas come from resolved base allowances and verified monthly units. */
export async function readAlwaysOnCapacityInTx(tx: Tx, accountId: string, table: ResolvedLimitTable, resolved: {
    limits: AccountLimitsV1; plan: PlanDefinitionV1 | null; graceEndsAt?: Date | null;
}) {
    const { selfHosted, monthlyOffer, status } = resolveAlwaysOnPlan(table, resolved.plan, resolved.graceEndsAt ?? null);
    const purchased = status === 'active' ? await readAccountPlanAddOnsInTx(tx, accountId, monthlyOffer?.addOns) : null;
    const managedUnits = purchased?.managedServers?.units ?? 0;
    const monitorUnits = purchased?.serverMonitors?.units ?? 0;
    const includedManagedServers = selfHosted ? null : resolved.limits.includedManagedServers ?? 0;
    const includedServerMonitors = selfHosted ? null : resolved.limits.includedServerMonitors ?? 0;
    return {
        selfHosted,
        monthlyOffer,
        status,
        managedServers: {
            included: includedManagedServers,
            addOnUnits: managedUnits,
            effective: includedManagedServers === null ? null : Math.min(Number.MAX_SAFE_INTEGER,
                includedManagedServers + managedUnits),
        },
        serverMonitors: {
            included: includedServerMonitors,
            addOnUnits: monitorUnits,
            effective: includedServerMonitors === null ? null : Math.min(Number.MAX_SAFE_INTEGER,
                includedServerMonitors + monitorUnits * SERVER_MONITOR_ADD_ON_PACK_SIZE),
        },
    };
}

type AlwaysOnCapacity = Awaited<ReturnType<typeof readAlwaysOnCapacityInTx>>;

export function withAlwaysOnLimits(limits: AccountLimitsV1, capacity: AlwaysOnCapacity | null): AccountLimitsV1 {
    return capacity ? { ...limits, managedServers: capacity.managedServers.effective, serverMonitors: capacity.serverMonitors.effective } : limits;
}

export async function readAccountAlwaysOnCapacityInTx(
    tx: Tx, accountId: string, table: LimitTable, now: Date,
): Promise<AlwaysOnCapacity | null> {
    if (!table.ok) return null;
    // Callers have already authenticated the Account. A self-hosted Home has no paid tier to look up.
    if (table.plans.size === 0) return await readAlwaysOnCapacityInTx(tx, accountId, table, { limits: table.base, plan: null });
    const entitlement = await readAccountPlanEntitlementInTx(tx, accountId, table, now, { includeVoiceBilling: false });
    if (!entitlement || (entitlement.account.plan !== null && !table.plans.has(entitlement.account.plan))) return null;
    const capacity = await readAlwaysOnCapacityInTx(tx, accountId, table, entitlement.resolved);
    if (!capacity.monthlyOffer || capacity.status !== 'active') return capacity;
    const pending = await readPendingAlwaysOnAddOnChangesInTx(tx, accountId);
    for (const change of pending) {
        const allowance = capacity[change.addOn];
        if (change.productId !== capacity.monthlyOffer.addOns[change.addOn].polarProductId || allowance.effective === null) continue;
        allowance.effective = Math.min(allowance.effective, (allowance.included ?? 0) + change.units * alwaysOnUnitsPerPack(change.addOn));
    }
    return capacity;
}

/** Paid capacity funds the Account's enrollments as a whole. A lapse leaves those enrollments in place. */
export async function readManagedRepairCapacityFailureInTx(
    tx: Tx, accountId: string, now: Date, env?: NodeJS.ProcessEnv,
): Promise<'management_off' | 'repair_unavailable' | null> {
    const table = resolveLimitTable(env ?? await readHomeEffectiveEnv({ tx }), now);
    const capacity = await readAccountAlwaysOnCapacityInTx(tx, accountId, table, now);
    if (!capacity) return 'repair_unavailable';
    const { effective } = capacity.managedServers;
    if (effective === null) return null;
    return effective === 0 || await countAccountManagedServersInTx(tx, accountId) > effective ? 'management_off' : null;
}

export function alwaysOnUnitsPerPack(addOn: AlwaysOnAddOnV1): number {
    return addOn === 'managedServers' ? 1 : SERVER_MONITOR_ADD_ON_PACK_SIZE;
}

export function alwaysOnLimitFailure(capacity: AlwaysOnCapacity, addOn: AlwaysOnAddOnV1, current: number): AlwaysOnLimitFailureV1 {
    const offer = capacity.monthlyOffer;
    return {
        ok: false,
        error: addOn === 'managedServers' ? 'managed_server_limit' : 'server_monitor_limit',
        included: capacity[addOn].included ?? 0,
        current,
        pricePreview: offer && {
            amountMinor: offer.addOns[addOn].amountMinor, currency: offer.price.currency,
            interval: 'month', unitsPerPack: alwaysOnUnitsPerPack(addOn),
        },
    };
}

/** Applies an explicit Machine-level 24/7 operations decision. Ordinary deploys omit it. */
export async function setManagedServerEnrollmentInTx(
    tx: Tx, accountId: string, input: Readonly<{ machineIds: readonly string[]; enabled: boolean }>,
) {
    const machineIds = [...new Set(input.machineIds)];
    let owned = 0;
    for (const chunk of portableQueryChunks({ values: machineIds, bindingsPerValue: 1, fixedBindings: 4 })) {
        owned += await tx.machine.count({ where: { id: { in: [...chunk] }, accountId, kind: 'persistent',
            revokedAt: null, replacedByMachineId: null } });
    }
    if (owned !== machineIds.length) return { ok: false as const, error: 'deployment_access_denied' as const };
    const keys = machineIds.map(machineId => managedServerEnrollmentPrefix(accountId) + machineId);
    if (!input.enabled) {
        await lockAlwaysOnCapacityInTx(tx, [accountId]);
        let removed = 0;
        for (const chunk of portableQueryChunks({ values: keys, bindingsPerValue: 1 })) {
            const result = await tx.simpleCache.deleteMany({ where: { key: { in: [...chunk] } } });
            removed += result.count;
        }
        for (const chunk of portableQueryChunks({ values: machineIds, bindingsPerValue: 1 })) {
            await tx.machineRepairCredential.deleteMany({ where: { machineId: { in: [...chunk] } } });
        }
        const { retireManagedRepairHomeMonitorsInTx } = await import('@/app/workers/homeMonitorPlacement');
        const { eraseManagedRepairReturnsInTx } = await import('@/app/machines/machineAutomaticRestart');
        await retireManagedRepairHomeMonitorsInTx(tx, accountId, machineIds);
        await eraseManagedRepairReturnsInTx(tx, accountId, machineIds);
        if (removed > 0) await markAccountChangedForPlanInTx(tx, accountId);
        return null;
    }
    const table = resolveLimitTable(await readHomeEffectiveEnv({ tx }));
    if (!table.ok) return { ok: false as const, error: 'plan_config_unavailable' as const };
    await lockAlwaysOnCapacityInTx(tx, [accountId]);
    if (table.plans.size > 0) {
        const capacity = await readAccountAlwaysOnCapacityInTx(tx, accountId, table, await readTransactionDatabaseTime(tx));
        if (!capacity) return { ok: false as const, error: 'plan_config_unavailable' as const };
        const { effective } = capacity.managedServers;
        if (effective !== null) {
            const { current, projected } = await countAccountManagedServersInTx(tx, accountId, machineIds);
            if (projected > effective && projected > current) return alwaysOnLimitFailure(capacity, 'managedServers', current);
        }
    }
    const existingKeys = new Set<string>();
    for (const chunk of portableQueryChunks({ values: keys, bindingsPerValue: 1 })) {
        const rows = await tx.simpleCache.findMany({
            where: { key: { in: [...chunk] } },
            select: { key: true },
        });
        for (const row of rows) existingKeys.add(row.key);
    }
    const missingKeys = keys.filter(key => !existingKeys.has(key));
    for (const chunk of portableQueryChunks({ values: missingKeys, bindingsPerValue: 2 })) {
        await tx.simpleCache.createMany({ data: chunk.map(key => ({ key, value: 'alwaysOn' })) });
    }
    if (missingKeys.length > 0) await markAccountChangedForPlanInTx(tx, accountId);
    return null;
}

export type HostedAccountLimitsResult =
    | Readonly<{
        ok: true;
        selfHosted: boolean;
        plan: PlanDefinitionV1 | null;
        inGrace: boolean;
        /** The selected billing entitlement cannot fund Voice; other limits remain available. */
        voiceBillingBlocked: boolean;
        team: Readonly<{ id: string; paidSeats: number; planEndsAt: Date | null }> | null;
        teamPool: TeamAccountPool | null;
        registeredMachinePool: RegisteredMachinePool | null;
        limits: AccountLimitsV1;
        allowances: ResolvedAccountAllowances;
    }>
    | Readonly<{ ok: false; error: 'plan_config_unavailable' | 'account_not_found' }>;

/** Projects the already selected Account entitlement for quota and admission readers. */
export function resolveHostedAccountLimits(
    table: ResolvedLimitTable,
    entitlement: NonNullable<Awaited<ReturnType<typeof readAccountPlanEntitlementInTx>>>,
    capacity: AlwaysOnCapacity | null,
): HostedAccountLimitsResult {
    if (!entitlement.planConfigAvailable) {
        return { ok: false, error: 'plan_config_unavailable' };
    }
    const selfHosted = table.plans.size === 0;
    const limits = withAlwaysOnLimits(entitlement.resolved.limits, capacity);
    return {
        ok: true,
        selfHosted,
        plan: entitlement.resolved.plan,
        inGrace: entitlement.resolved.graceEndsAt !== null,
        voiceBillingBlocked: (entitlement.team ?? entitlement.account).planVoiceBillingBlocked === true,
        team: entitlement.team,
        teamPool: entitlement.teamPool,
        registeredMachinePool: entitlement.registeredMachinePool,
        limits,
        allowances: resolveAccountAllowances(limits, { selfHosted }),
    };
}

/**
 * Fail-closed limit reader for spend-bearing hosted resources (Voice, Managed Servers,
 * Server Monitors & probes, Automations, Webhooks, Hosted Homes, Hosted Analytics).
 * Unset `HAPPIER_PLANS__CONFIG` (self-hosted default) has `table.ok === true` and resolves
 * `unlimited`; malformed config or an unknown persisted plan ID fails closed instead of falling
 * back to `UNLIMITED_ACCOUNT_LIMITS`.
 */
export async function readHostedAccountLimitsInTx(
    tx: Tx,
    accountId: string,
    env: NodeJS.ProcessEnv,
    now = new Date(),
    options: Readonly<{ includeVoiceBilling?: boolean; includeAlwaysOn?: boolean }> = {},
): Promise<HostedAccountLimitsResult> {
    const table = resolveLimitTable(env);
    if (!table.ok) return { ok: false, error: 'plan_config_unavailable' };
    const entitlement = await readHostedBaseEntitlementInTx(tx, accountId, table, now, options);
    if (!entitlement.ok) return entitlement;
    const capacity = options.includeAlwaysOn && table.config?.alwaysOn
        ? await readAlwaysOnCapacityInTx(tx, accountId, table, entitlement.resolved) : null;
    return resolveHostedAccountLimits(table, entitlement, capacity);
}

export type CloudComputerSource = Readonly<{ team: Readonly<{ id: string; name: string }> | null; allowance: ResolvedAllowance }>;

export function seatedComputeTeamMembershipWhere(now: Date, plansDecide: boolean) {
    return { ...EFFECTIVE_TEAM_MEMBERSHIP_WHERE, ...SEATED_TEAM_ROLE_WHERE,
        team: plansDecide ? { ...paidTeamWhere(now), planVoiceBillingBlocked: false } : { archivedAt: null } };
}

/** Teams in which this Account has a compute seat under this Home's plan policy. */
export async function readSeatedComputeTeamsInTx(tx: Tx, accountId: string, now: Date, plansDecide: boolean) {
    return await tx.teamMembership.findMany({
        where: { accountId, ...seatedComputeTeamMembershipWhere(now, plansDecide) },
        select: { team: { select: { id: true, name: true, planEndsAt: true, managedDefaults: true } } }, orderBy: { teamId: 'asc' },
    });
}

/** Only a current member gets the seat remedy for a paid Team. */
export async function isPaidComputeTeamGuestInTx(tx: Tx, accountId: string, teamId: string, now: Date): Promise<boolean> {
    return (await readPaidComputeTeamGuestTeamsInTx(tx, accountId, now, teamId)).length > 0;
}

/** The paid Teams that can give this current guest a seat. */
export async function readPaidComputeTeamGuestTeamsInTx(tx: Tx, accountId: string, now: Date, teamId?: string) {
    const memberships = await tx.teamMembership.findMany({
        where: { accountId, ...(teamId === undefined ? {} : { teamId }),
            ...EFFECTIVE_TEAM_MEMBERSHIP_WHERE, role: 'guest', team: paidTeamWhere(now) },
        select: { team: { select: { id: true, name: true } } },
        orderBy: { teamId: 'asc' },
    });
    return memberships.map(({ team }) => team);
}

/**
 * Where a person's hours of cloud computers come from, on a Home with plans: their own plan, and each Team they have a paid seat in.
 * Nobody wins here as for other limits, so the hours of one never stand in for another's.
 */
export async function readCloudComputerSourcesInTx(tx: Tx, accountId: string, table: ResolvedLimitTable, now: Date, seatedTeams?: Awaited<ReturnType<typeof readSeatedComputeTeamsInTx>>): Promise<CloudComputerSource[]> {
    const account = await tx.account.findUnique({ where: { id: accountId }, select: { plan: true, planSource: true, planEndsAt: true, planVoiceBillingBlocked: true } });
    if (!account) return [];
    const hours = (limits: AccountLimitsV1) => resolveAccountAllowances(limits, { selfHosted: false }).cloudComputerHoursPerMonth;
    // A failed payment ends the hours at once, not only with the month that was paid.
    const own = account.planVoiceBillingBlocked || account.plan !== null && !table.plans.has(account.plan) ? { kind: 'disabled' as const }
        : hours(resolveAccountPlan({ account, table, now }).limits);
    const seats = seatedTeams ?? await readSeatedComputeTeamsInTx(tx, accountId, now, true);
    return [{ team: null, allowance: own }, ...seats.flatMap(({ team: { id, name, planEndsAt } }) => {
        const resolved = resolveTeamPlanLimits(table, planEndsAt, now);
        const allowance = resolved && hours(resolved.limits);
        return allowance && allowance.kind !== 'disabled' ? [{ team: { id, name }, allowance }] : [];
    })];
}

export type ResolvedTeamLimits = Readonly<{
    teamId: string;
    paidSeats: number;
    plan: PlanDefinitionV1 | null;
    teamPool: TeamAccountPool | null;
    limits: AccountLimitsV1;
    pooledLimits: AccountLimitsV1;
    allowances: ResolvedAccountAllowances;
    pooledAllowances: ResolvedAccountAllowances;
}>;

/** Resolves Team-scoped limits and seat-pooled workspace quotas from one canonical owner. */
export async function readTeamLimitsInTx(
    tx: Tx,
    teamId: string,
    env: NodeJS.ProcessEnv,
    now = new Date(),
): Promise<ResolvedTeamLimits | null> {
    const table = resolveLimitTable(env, now);
    if (!table.ok) return null;
    return readTeamLimitsFromTableInTx(tx, teamId, table, now);
}

function resolveTeamLimitsFromRow(
    team: Readonly<{ id: string; archivedAt: Date | null; paidSeats: number; planEndsAt: Date | null }>,
    table: ResolvedLimitTable,
    now: Date,
): ResolvedTeamLimits | null {
    if (team.archivedAt !== null) return null;
    const selfHosted = table.plans.size === 0;
    const resolved = team.paidSeats > 0 ? resolveTeamPlanLimits(table, team.planEndsAt, now) : null;
    if (!resolved?.plan) {
        const allowances = resolveAccountAllowances(table.base, { selfHosted });
        return {
            teamId: team.id,
            paidSeats: team.paidSeats,
            plan: null,
            teamPool: null,
            limits: table.base,
            pooledLimits: table.base,
            allowances,
            pooledAllowances: allowances,
        };
    }
    const teamLimits = withTeamAnalyticsPoolLimit(table, resolved.limits, resolved.graceEndsAt !== null);
    const registeredMachinePool = resolveRegisteredMachinePool(table, team, resolved.graceEndsAt);
    const teamPool = resolveTeamAccountPool(table, team, { ...resolved, limits: teamLimits }, now);
    const pooledLimits = teamPool ? {
        ...teamPool.limits,
        ...(registeredMachinePool && { registeredPersistentMachinesMax: registeredMachinePool.limit }),
    } : table.base;
    return {
        teamId: team.id,
        paidSeats: team.paidSeats,
        plan: resolved.plan,
        teamPool,
        limits: teamLimits,
        pooledLimits,
        allowances: resolveAccountAllowances(teamLimits, { selfHosted }),
        pooledAllowances: resolveAccountAllowances(pooledLimits, { selfHosted }),
    };
}

async function readTeamLimitsFromTableInTx(tx: Tx, teamId: string, table: ResolvedLimitTable, now: Date):
    Promise<ResolvedTeamLimits | null> {
    const team = await tx.team.findUnique({
        where: { id: teamId },
        select: { id: true, archivedAt: true, paidSeats: true, planEndsAt: true },
    });
    return team ? resolveTeamLimitsFromRow(team, table, now) : null;
}

export type HostedTeamLimitsResult =
    | Readonly<{ ok: true; value: ResolvedTeamLimits }>
    | Readonly<{ ok: false; error: 'plan_config_unavailable' | 'team_not_found' }>;

/** Fail-closed Team-scoped limit reader for spend-bearing Team workspace resources. */
export async function readHostedTeamLimitsInTx(
    tx: Tx,
    teamId: string,
    env: NodeJS.ProcessEnv,
    now = new Date(),
): Promise<HostedTeamLimitsResult> {
    const table = resolveLimitTable(env, now);
    if (!table.ok) return { ok: false, error: 'plan_config_unavailable' };
    const resolved = await readTeamLimitsFromTableInTx(tx, teamId, table, now);
    if (!resolved) return { ok: false, error: 'team_not_found' };
    return { ok: true, value: resolved };
}

export type HostedCapRolloutMode = 'off' | 'shadow' | 'warn' | 'enforce';

/**
 * Operator rollout mode for new capacity caps (`off -> shadow -> warn -> enforce`).
 * Defaults to `'enforce'` so production launch enforces unless an operator explicitly opts into
 * `'off'`, `'shadow'`, or `'warn'` via `HAPPIER_PLANS__CAPACITY_ROLLOUT_MODE` or a per-cap override.
 */
export function readHostedCapRolloutMode(
    env: NodeJS.ProcessEnv,
    overrideEnvKey?: string,
): HostedCapRolloutMode {
    const raw = (overrideEnvKey ? env[overrideEnvKey] : undefined)
        ?? env.HAPPIER_PLANS__CAPACITY_ROLLOUT_MODE;
    const normalized = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    if (normalized === 'off' || normalized === 'shadow' || normalized === 'warn' || normalized === 'enforce') {
        return normalized;
    }
    return 'enforce';
}

export type HostedCapAdmissionResult =
    | Readonly<{
        ok: true;
        allowance: ResolvedAllowance;
        rolloutShadowExceeded?: true;
        rolloutWarning?: Readonly<{ error: string; limit: number; current: number }>;
    }>
    | Readonly<{
        ok: false;
        error:
            | 'plan_config_unavailable'
            | 'account_not_found'
            | 'team_not_found'
            | 'registered_persistent_machines_limit'
            | 'concurrent_interactive_runs_limit'
            | 'automation_concurrent_runs_limit'
            | 'hosted_ingress_events_limit'
            | 'always_on_required'
            | 'webhook_deliveries_limit'
            | 'server_monitor_probe_limit'
            | 'hosted_homes_limit'
            | 'hosted_analytics_events_limit';
        limit?: number;
        current?: number;
    }>;

function applyHostedCapRolloutMode(
    admission: HostedCapAdmissionResult,
    allowance: ResolvedAllowance,
    mode: HostedCapRolloutMode,
    context: Readonly<{ cap: string; accountId: string }>,
): HostedCapAdmissionResult {
    if (admission.ok || mode === 'enforce') return admission;
    if (admission.error === 'plan_config_unavailable' || admission.error === 'account_not_found' || admission.error === 'team_not_found') {
        return admission;
    }
    const limit = admission.limit ?? 0;
    const current = admission.current ?? 0;
    if (mode === 'shadow') {
        log(
            { module: 'plans', event: 'hosted_cap_rollout_shadow', cap: context.cap, accountId: context.accountId, current, limit },
            `Hosted cap shadow exceeded for ${context.cap} (${current}/${limit})`,
        );
        return { ok: true, allowance, rolloutShadowExceeded: true };
    }
    warn(
        { module: 'plans', event: 'hosted_cap_rollout_warn', cap: context.cap, accountId: context.accountId, current, limit },
        `Hosted cap warning for ${context.cap} (${current}/${limit})`,
    );
    return { ok: true, allowance, rolloutWarning: { error: admission.error, limit, current } };
}

function checkFiniteAllowance(
    allowance: ResolvedAllowance,
    current: number,
    requestedDelta: number,
    error: Extract<HostedCapAdmissionResult, { ok: false }>['error'],
): HostedCapAdmissionResult {
    if (allowance.kind === 'unlimited') return { ok: true, allowance };
    if (allowance.kind === 'disabled') return { ok: false, error, limit: 0, current };
    if (current + requestedDelta > allowance.value) {
        return { ok: false, error, limit: allowance.value, current };
    }
    return { ok: true, allowance };
}

/**
 * Enforces `registeredPersistentMachinesMax` after staging a persistent registration:
 * - Counts ONLY `kind = 'persistent'`, `revokedAt = null`, `replacedByMachineId = null`
 * - Excludes ephemeral/one-off runners (callers skip for non-persistent kinds)
 * - Only replacing a previously counted Machine leaves the count unchanged
 * - Self-hosted servers return `unlimited` in 0 queries when unset
 */
export async function admitRegisteredPersistentMachineInTx(
    tx: Tx,
    input: Readonly<{
        accountId: string;
        registeredSlotDelta: 0 | 1;
        env: NodeJS.ProcessEnv;
        now?: Date;
    }>,
): Promise<HostedCapAdmissionResult> {
    const rolloutMode = readHostedCapRolloutMode(input.env, 'HAPPIER_PLANS__MACHINES_ROLLOUT_MODE');
    if (rolloutMode === 'off') return { ok: true, allowance: { kind: 'unlimited' } };
    const table = resolveLimitTable(input.env);
    if (!table.ok) return { ok: false, error: 'plan_config_unavailable' };
    if (table.plans.size === 0 && table.base.registeredPersistentMachinesMax === undefined) {
        return { ok: true, allowance: { kind: 'unlimited' } };
    }
    const now = input.now ?? new Date();
    const hosted = await readHostedAccountLimitsInTx(tx, input.accountId, input.env, now, { includeVoiceBilling: false });
    if (!hosted.ok) return hosted;
    const allowance = hosted.allowances.registeredPersistentMachinesMax;
    if (allowance.kind === 'unlimited' || input.registeredSlotDelta === 0) return { ok: true, allowance };
    if (allowance.kind === 'disabled') {
        return applyHostedCapRolloutMode(
            { ok: false, error: 'registered_persistent_machines_limit', limit: 0, current: 0 },
            allowance,
            rolloutMode,
            { cap: 'registeredPersistentMachinesMax', accountId: input.accountId },
        );
    }
    const pool = hosted.registeredMachinePool;
    // Account registration already holds its Account lock. The shared capacity needs the Team lock as well.
    if (pool) await acquireTeamMutationLockInTx(tx, pool.teamId);
    const activePersistentMachines = await countRegisteredPersistentMachinesInTx(tx, input.accountId, pool, now);
    return applyHostedCapRolloutMode(
        checkFiniteAllowance(allowance, activePersistentMachines - input.registeredSlotDelta, input.registeredSlotDelta,
            'registered_persistent_machines_limit'),
        allowance,
        rolloutMode,
        { cap: 'registeredPersistentMachinesMax', accountId: input.accountId },
    );
}

/**
 * Enforces `concurrentInteractiveRuns` against admitted top-level `in_progress` `SessionTurn`s:
 * - Counts ONLY `status = 'in_progress'` AND `workDepth = 0` (top-level turns)
 * - Does NOT count `Session.active`, idle/open/offline/history sessions, or subagents (`workDepth > 0`)
 * - Checked only at new turn admission (never drops mid-stream traffic)
 * - Self-hosted servers return `unlimited` in 0 queries
 */
export async function admitConcurrentInteractiveRunInTx(
    tx: Tx,
    input: Readonly<{
        accountId: string;
        env: NodeJS.ProcessEnv;
        now?: Date;
    }>,
): Promise<HostedCapAdmissionResult> {
    const rolloutMode = readHostedCapRolloutMode(input.env, 'HAPPIER_PLANS__INTERACTIVE_RUNS_ROLLOUT_MODE');
    if (rolloutMode === 'off') return { ok: true, allowance: { kind: 'unlimited' } };
    const table = resolveLimitTable(input.env);
    if (!table.ok) return { ok: false, error: 'plan_config_unavailable' };
    if (table.plans.size === 0 && table.base.concurrentInteractiveRuns === undefined) {
        return { ok: true, allowance: { kind: 'unlimited' } };
    }
    const now = input.now ?? new Date();
    const hosted = await readHostedAccountLimitsInTx(tx, input.accountId, input.env, now);
    if (!hosted.ok) return hosted;
    const allowance = hosted.allowances.concurrentInteractiveRuns;
    if (allowance.kind === 'unlimited') return { ok: true, allowance };
    if (allowance.kind === 'disabled') {
        return applyHostedCapRolloutMode(
            { ok: false, error: 'concurrent_interactive_runs_limit', limit: 0, current: 0 },
            allowance,
            rolloutMode,
            { cap: 'concurrentInteractiveRuns', accountId: input.accountId },
        );
    }
    if (hosted.teamPool) await acquireTeamMutationLockInTx(tx, hosted.teamPool.teamId);
    const activeTopLevelTurns = await countConcurrentInteractiveRunsInTx(tx, input.accountId, hosted.teamPool);
    return applyHostedCapRolloutMode(
        checkFiniteAllowance(allowance, activeTopLevelTurns, 1, 'concurrent_interactive_runs_limit'),
        allowance,
        rolloutMode,
        { cap: 'concurrentInteractiveRuns', accountId: input.accountId },
    );
}

/** Enforces `automationConcurrentRuns` against live active `AutomationRun` rows (0 queries when self-hosted). */
export async function admitAutomationConcurrentRunInTx(
    tx: Tx,
    accountId: string,
    env: NodeJS.ProcessEnv,
    now = new Date(),
    readReplacedQueuedSlots?: () => Promise<number>,
): Promise<HostedCapAdmissionResult> {
    const rolloutMode = readHostedCapRolloutMode(env, 'HAPPIER_PLANS__AUTOMATION_RUNS_ROLLOUT_MODE');
    if (rolloutMode === 'off') return { ok: true, allowance: { kind: 'unlimited' } };
    const table = resolveLimitTable(env);
    if (!table.ok) return { ok: false, error: 'plan_config_unavailable' };
    if (table.plans.size === 0 && table.base.automationConcurrentRuns === undefined) {
        return { ok: true, allowance: { kind: 'unlimited' } };
    }
    const hosted = await readHostedAccountLimitsInTx(tx, accountId, env, now);
    if (!hosted.ok) return hosted;
    const allowance = hosted.allowances.automationConcurrentRuns;
    if (allowance.kind === 'unlimited') return { ok: true, allowance };
    if (allowance.kind === 'disabled') {
        return applyHostedCapRolloutMode(
            { ok: false, error: 'automation_concurrent_runs_limit', limit: 0, current: 0 },
            allowance,
            rolloutMode,
            { cap: 'automationConcurrentRuns', accountId },
        );
    }
    if (hosted.teamPool) await acquireTeamMutationLockInTx(tx, hosted.teamPool.teamId);
    const activeRuns = await countConcurrentAutomationRunsInTx(tx, accountId, hosted.teamPool);
    const replacedQueuedSlots = await readReplacedQueuedSlots?.() ?? 0;
    return applyHostedCapRolloutMode(
        checkFiniteAllowance(allowance, activeRuns - replacedQueuedSlots, 1, 'automation_concurrent_runs_limit'),
        allowance,
        rolloutMode,
        { cap: 'automationConcurrentRuns', accountId },
    );
}

/**
 * Enforces `hostedIngressEventsPerMonth` (webhooks, Telegram/Slack/Discord/email events, and
 * 0-machine API deploy ops) counted ONLY after signature verification, dedup, and sender auth.
 * The caller uses the same serializable transaction for the debit and the durable ingress effect.
 */
export async function admitHostedIngressEventInTx(
    tx: Tx,
    input: Readonly<{
        accountId: string;
        env: NodeJS.ProcessEnv;
        now?: Date;
        requestedEvents?: number;
        requireSharedAppEntitlement?: boolean;
    }>,
): Promise<HostedCapAdmissionResult> {
    const table = resolveLimitTable(input.env);
    if (!table.ok) return { ok: false, error: 'plan_config_unavailable' };
    if (table.plans.size === 0 && table.base.hostedIngressEventsPerMonth === undefined) {
        return { ok: true, allowance: { kind: 'unlimited' } };
    }
    const now = input.now ?? new Date();
    const entitlement = await readHostedBaseEntitlementInTx(tx, input.accountId, table, now, { includeVoiceBilling: false });
    if (!entitlement.ok) return entitlement;
    if (input.requireSharedAppEntitlement && !hasHostedSharedAppEntitlement(table, entitlement.resolved)) {
        return { ok: false, error: 'always_on_required' };
    }
    const { teamPool } = entitlement;
    const allowance = resolveAccountAllowances(teamPool?.limits ?? entitlement.resolved.limits,
        { selfHosted: table.plans.size === 0 }).hostedIngressEventsPerMonth;
    if (allowance.kind === 'unlimited') return { ok: true, allowance };
    const owner = resolveAccountQuotaOwner(input.accountId, teamPool?.teamId ?? null, 'hosted_ingress_events');
    const limit = allowance.kind === 'limited' ? allowance.value : 0;
    const usage = await reserveHostedUsageBucketInTx(tx, {
        ...owner, accountId: input.accountId, metric: 'hosted_ingress_events', now, limit,
        delta: Math.max(1, input.requestedEvents ?? 1), settleImmediately: true,
    });
    return usage.ok
        ? { ok: true, allowance: allowance.kind === 'disabled'
            ? { kind: 'limited' as const, value: await readHostedUsageEffectiveLimitInTx(tx, {
                ...owner, period: formatUtcUsagePeriod(now), metric: 'hosted_ingress_events',
            }, limit, now) }
            : allowance }
        : { ok: false, error: 'hosted_ingress_events_limit', limit: usage.limit, current: usage.used };
}

/** Debits one verified, deduplicated webhook in its delivery transaction. */
export async function admitWebhookDeliveryInTx(
    tx: Tx,
    accountId: string,
    env: NodeJS.ProcessEnv,
    now = new Date(),
    requireSharedAppEntitlement = false,
): Promise<HostedCapAdmissionResult> {
    return await admitHostedIngressEventInTx(tx, { accountId, env, now, requireSharedAppEntitlement });
}

/**
 * Enforces probe-execution eligibility on hosted plans:
 * - fails closed if `serverMonitors` allowance is disabled (e.g. plan lapsed after trigger creation)
 * - enforces `serverMonitorProbesPerMonth` when a monthly probe budget is declared
 * Self-hosted servers (no paid plans configured) return `unlimited` in 0 queries.
 */
export async function admitServerMonitorProbeInTx(
    tx: Tx,
    accountId: string,
    env: NodeJS.ProcessEnv,
    now = new Date(),
): Promise<HostedCapAdmissionResult & Readonly<{ park?: true }>> {
    const table = resolveLimitTable(env);
    if (!table.ok) return { ok: false, error: 'plan_config_unavailable' };
    if (table.plans.size === 0) return { ok: true, allowance: { kind: 'unlimited' } };
    await lockAlwaysOnCapacityInTx(tx, [accountId]);
    const hosted = await readHostedAccountLimitsInTx(tx, accountId, env, now, { includeVoiceBilling: false, includeAlwaysOn: true });
    if (!hosted.ok) return hosted;
    const monitorsAllowance = hosted.allowances.serverMonitors.kind !== 'disabled'
        ? hosted.allowances.serverMonitors : hosted.allowances.includedServerMonitors;
    if (monitorsAllowance.kind === 'disabled') {
        return { ok: false, error: 'server_monitor_probe_limit', limit: 0, current: 0, park: true };
    }
    if (hosted.limits.serverMonitorProbesPerMonth === undefined) {
        return { ok: true, allowance: monitorsAllowance };
    }
    const allowance = hosted.allowances.serverMonitorProbesPerMonth;
    if (allowance.kind !== 'limited') return checkFiniteAllowance(allowance, 0, 1, 'server_monitor_probe_limit');

    // A claimed probe spends its unit before I/O, even if the network fails or the worker exits.
    const usage = await reserveHostedUsageBucketInTx(tx, {
        ownerKind: 'account', ownerId: accountId, metric: 'server_monitor_probes',
        now, delta: 1, limit: allowance.value, settleImmediately: true,
    });
    return usage.ok
        ? { ok: true, allowance }
        : { ok: false, error: 'server_monitor_probe_limit', limit: usage.limit, current: usage.used };
}

/** Canonical `hostedHomesMax` admission owner (consumed by Hosted Home creation). */
export async function admitHostedHomeCreationInTx(
    tx: Tx,
    accountId: string,
    currentHostedHomesCount: number,
    env: NodeJS.ProcessEnv,
    now = new Date(),
): Promise<HostedCapAdmissionResult> {
    const table = resolveLimitTable(env);
    if (!table.ok) return { ok: false, error: 'plan_config_unavailable' };
    if (table.plans.size === 0) return { ok: true, allowance: { kind: 'unlimited' } };
    const hosted = await readHostedAccountLimitsInTx(tx, accountId, env, now);
    if (!hosted.ok) return hosted;
    return checkFiniteAllowance(hosted.allowances.hostedHomesMax, currentHostedHomesCount, 1, 'hosted_homes_limit');
}

type HostedGrowthSpeedMetric = Extract<HostedUsageBucketMetric, `growth_speed_${string}`>;
export type HostedGrowthMetric = Exclude<Extract<HostedUsageBucketMetric, `growth_${string}`>, HostedGrowthSpeedMetric>;

const GROWTH_LIMIT_KEY_BY_METRIC = {
    growth_crawl_pages: 'growthCrawlPagesPerMonth',
    growth_gsc_syncs: 'growthGscSyncsPerMonth',
    growth_social_jobs: 'growthSocialJobsPerMonth',
} as const satisfies Record<HostedGrowthMetric, keyof AccountLimitsV1>;

export class HostedGrowthPlacementPlanError extends Error {
    constructor(readonly code: 'growth_plan_required' | 'plan_config_unavailable' | 'account_not_found') {
        super(code);
        this.name = 'HostedGrowthPlacementPlanError';
    }
}

/** Placement uploads retained history without spending a scheduled-job allowance. */
export async function requireHostedGrowthPlacementPlanInTx(tx: Tx, accountId: string, env: NodeJS.ProcessEnv, now = new Date()): Promise<void> {
    const hosted = await readHostedAccountLimitsInTx(tx, accountId, env, now, { includeVoiceBilling: false });
    if (!hosted.ok) throw new HostedGrowthPlacementPlanError(hosted.error);
    if (Object.values(GROWTH_LIMIT_KEY_BY_METRIC).every(key => hosted.allowances[key].kind === 'disabled')) {
        throw new HostedGrowthPlacementPlanError('growth_plan_required');
    }
}

async function readGrowthUsageOwnerInTx(tx: Tx, accountId: string, teamId: string | null | undefined,
    metric: HostedGrowthMetric, env: NodeJS.ProcessEnv, now: Date) {
    if (teamId) {
        const hosted = await readHostedTeamLimitsInTx(tx, teamId, env, now);
        if (!hosted.ok) return hosted;
        return { ok: true as const, allowance: hosted.value.pooledAllowances[GROWTH_LIMIT_KEY_BY_METRIC[metric]],
            ownerKind: 'team' as const, ownerId: teamId };
    }
    const hosted = await readHostedAccountLimitsInTx(tx, accountId, env, now, { includeVoiceBilling: false });
    if (!hosted.ok) return hosted;
    return { ok: true as const, allowance: hosted.allowances[GROWTH_LIMIT_KEY_BY_METRIC[metric]],
        ...resolveAccountQuotaOwner(accountId, hosted.teamPool?.teamId ?? null, metric) };
}

/** Scheduling checks the selected payer's current funded tier without spending a future unit. */
export async function admitHostedGrowthSocialScheduleInTx(tx: Tx, accountId: string, env: NodeJS.ProcessEnv,
    now = new Date(), teamId?: string | null) {
    const hosted = await readGrowthUsageOwnerInTx(tx, accountId, teamId, 'growth_social_jobs', env, now);
    if (!hosted.ok) return hosted;
    return hosted.allowance.kind === 'disabled'
        ? { ok: false as const, error: 'growth_social_plan_required' as const }
        : { ok: true as const };
}

/** Growth uses the effective funded tier and the same Account/Team owner as hosted Plans. */
export async function reserveHostedGrowthUsageInTx(tx: Tx, input: Readonly<{
    accountId: string;
    env: NodeJS.ProcessEnv;
    now: Date;
    units: number;
}> & (Readonly<{ metric: HostedGrowthMetric; teamId?: string | null; upTo?: number }>
    | Readonly<{ metric: HostedGrowthSpeedMetric; requestWindow: Readonly<{ seconds: number; allowance: number }> }>)) {
    if ('requestWindow' in input) {
        await requireHostedGrowthPlacementPlanInTx(tx, input.accountId, input.env, input.now);
        return reserveHostedUsageBucketInTx(tx, { ownerKind: 'account', ownerId: input.accountId,
            metric: input.metric, delta: input.units, limit: input.requestWindow.allowance, settleImmediately: true,
            period: formatUtcUsageWindow(input.now, input.requestWindow.seconds), now: input.now });
    }
    const hosted = await readGrowthUsageOwnerInTx(tx, input.accountId, input.teamId,
        input.metric, input.env, input.now);
    if (!hosted.ok) return hosted;
    const allowance = hosted.allowance;
    const limit = allowance.kind === 'unlimited' ? MAX_HOSTED_USAGE_BUCKET_UNITS
        : allowance.kind === 'limited' ? Math.min(allowance.value, MAX_HOSTED_USAGE_BUCKET_UNITS) : 0;
    const reservation = await reserveHostedUsageBucketInTx(tx, { ownerKind: hosted.ownerKind, ownerId: hosted.ownerId,
        accountId: input.accountId,
        metric: input.metric, delta: input.units, upTo: input.upTo, limit, now: input.now });
    return reservation.ok ? { ...reservation, baseLimit: limit } : reservation;
}

function hostedAnalyticsOwnerKey(owner: string | Readonly<{ teamId: string }>): string {
    return typeof owner === 'string' ? `account:${owner}` : `team:${owner.teamId}`;
}

function evaluateHostedAnalyticsEventAllowance(
    base: ResolvedAllowance,
    grantAmount: number,
    currentMonthEvents: number,
    requestedEvents: number,
): HostedCapAdmissionResult {
    const baseLimit = base.kind === 'limited' ? base.value : base.kind === 'unlimited' ? Infinity : 0;
    const effectiveLimit = Math.min(MAX_HOSTED_USAGE_BUCKET_UNITS, Math.max(0, Math.floor(baseLimit)) + grantAmount);
    const allowance = base.kind === 'unlimited' ? base : { kind: 'limited' as const, value: effectiveLimit };
    const admission = checkFiniteAllowance(
        allowance,
        currentMonthEvents,
        Math.max(1, requestedEvents),
        'hosted_analytics_events_limit',
    );
    return admission.ok ? { ok: true as const, allowance: base } : admission;
}

/** Batched canonical `hostedAnalyticsEventsPerMonth` admission owner for multi-owner pages. */
export async function admitHostedAnalyticsEventsBatchInTx(
    tx: Tx,
    owners: readonly (string | Readonly<{ teamId: string }>)[],
    currentMonthEvents: number,
    requestedEvents: number,
    env: NodeJS.ProcessEnv,
    now = new Date(),
): Promise<Map<string, HostedCapAdmissionResult>> {
    const results = new Map<string, HostedCapAdmissionResult>();
    if (owners.length === 0) return results;
    const table = resolveLimitTable(env, now);
    if (!table.ok) {
        for (const owner of owners) results.set(hostedAnalyticsOwnerKey(owner), { ok: false, error: 'plan_config_unavailable' });
        return results;
    }
    if (table.plans.size === 0) {
        const unlimited: HostedCapAdmissionResult = { ok: true, allowance: { kind: 'unlimited' } };
        for (const owner of owners) results.set(hostedAnalyticsOwnerKey(owner), unlimited);
        return results;
    }
    const accountIds = [...new Set(owners.filter((owner): owner is string => typeof owner === 'string'))];
    const teamIds = [...new Set(owners.filter((owner): owner is Readonly<{ teamId: string }> => typeof owner !== 'string').map((owner) => owner.teamId))];
    const period = formatUtcUsagePeriod(now);

    if (accountIds.length > 0) {
        const entitlements = await readAccountPlanEntitlementsInTx(tx, accountIds, table, now, { includeVoiceBilling: false });
        const baseByAccountId = new Map<string, ResolvedAllowance>();
        const grantAccountIds: string[] = [];
        for (const accountId of accountIds) {
            const key = hostedAnalyticsOwnerKey(accountId);
            const entitlement = entitlements.get(accountId);
            if (!entitlement) {
                results.set(key, { ok: false, error: 'account_not_found' });
                continue;
            }
            const hosted = resolveHostedAccountLimits(table, entitlement, null);
            if (!hosted.ok) {
                results.set(key, hosted);
                continue;
            }
            const base = hosted.allowances.hostedAnalyticsEventsPerMonth;
            baseByAccountId.set(accountId, base);
            if (base.kind !== 'unlimited') grantAccountIds.push(accountId);
        }
        const grants = grantAccountIds.length > 0
            ? await readHostedUsageGrantAmountsInTx(tx, {
                ownerKind: 'account',
                ownerIds: grantAccountIds,
                period,
                metric: 'analytics_events',
            }, now)
            : new Map<string, number>();
        for (const [accountId, base] of baseByAccountId) {
            results.set(
                hostedAnalyticsOwnerKey(accountId),
                evaluateHostedAnalyticsEventAllowance(base, grants.get(accountId) ?? 0, currentMonthEvents, requestedEvents),
            );
        }
    }

    if (teamIds.length > 0) {
        const teamById = new Map<string, ResolvedTeamLimits>();
        for (const chunk of portableQueryChunks({ values: teamIds, bindingsPerValue: 1, fixedBindings: 1 })) {
            const rows = await tx.team.findMany({
                where: { id: { in: [...chunk] } },
                select: { id: true, archivedAt: true, paidSeats: true, planEndsAt: true },
            });
            for (const row of rows) {
                const resolved = resolveTeamLimitsFromRow(row, table, now);
                if (resolved) teamById.set(row.id, resolved);
            }
        }
        const baseByTeamId = new Map<string, ResolvedAllowance>();
        const grantTeamIds: string[] = [];
        for (const teamId of teamIds) {
            const key = hostedAnalyticsOwnerKey({ teamId });
            const resolved = teamById.get(teamId);
            if (!resolved) {
                results.set(key, { ok: false, error: 'team_not_found' });
                continue;
            }
            const base = resolved.pooledAllowances.hostedAnalyticsEventsPerMonth;
            baseByTeamId.set(teamId, base);
            if (base.kind !== 'unlimited') grantTeamIds.push(teamId);
        }
        const grants = grantTeamIds.length > 0
            ? await readHostedUsageGrantAmountsInTx(tx, {
                ownerKind: 'team',
                ownerIds: grantTeamIds,
                period,
                metric: 'analytics_events',
            }, now)
            : new Map<string, number>();
        for (const [teamId, base] of baseByTeamId) {
            results.set(
                hostedAnalyticsOwnerKey({ teamId }),
                evaluateHostedAnalyticsEventAllowance(base, grants.get(teamId) ?? 0, currentMonthEvents, requestedEvents),
            );
        }
    }

    return results;
}

/** The month's Analytics events the plan includes. The usage bucket adds granted events when it reserves. */
export async function readHostedAnalyticsEventsAllowanceInTx(
    tx: Tx,
    owner: string | Readonly<{ teamId: string }>,
    env: NodeJS.ProcessEnv,
    now = new Date(),
): Promise<HostedCapAdmissionResult> {
    const table = resolveLimitTable(env);
    if (!table.ok) return { ok: false, error: 'plan_config_unavailable' };
    if (table.plans.size === 0) return { ok: true, allowance: { kind: 'unlimited' } };
    if (typeof owner !== 'string') {
        const hosted = await readHostedTeamLimitsInTx(tx, owner.teamId, env, now);
        return hosted.ok ? { ok: true, allowance: hosted.value.pooledAllowances.hostedAnalyticsEventsPerMonth } : hosted;
    }
    const hosted = await readHostedAccountLimitsInTx(tx, owner, env, now);
    return hosted.ok ? { ok: true, allowance: hosted.allowances.hostedAnalyticsEventsPerMonth } : hosted;
}

/** Canonical `hostedAnalyticsEventsPerMonth` admission owner. */
export async function admitHostedAnalyticsEventsInTx(
    tx: Tx,
    owner: string | Readonly<{ teamId: string }>,
    currentMonthEvents: number,
    requestedEvents: number,
    env: NodeJS.ProcessEnv,
    now = new Date(),
): Promise<HostedCapAdmissionResult> {
    const base = await readHostedAnalyticsEventsAllowanceInTx(tx, owner, env, now);
    if (!base.ok || base.allowance.kind === 'unlimited') return base;
    const effectiveLimit = await readHostedUsageEffectiveLimitInTx(tx, {
        ...(typeof owner === 'string' ? { ownerKind: 'account' as const, ownerId: owner } : { ownerKind: 'team' as const, ownerId: owner.teamId }),
        period: formatUtcUsagePeriod(now), metric: 'analytics_events',
    }, base.allowance.kind === 'limited' ? base.allowance.value : 0, now);
    const admission = checkFiniteAllowance({ kind: 'limited', value: effectiveLimit },
        currentMonthEvents, Math.max(1, requestedEvents), 'hosted_analytics_events_limit');
    return admission.ok ? base : admission;
}

/** Batched grace-start across one or more Accounts leaving a Team, resolving env, DB clock, entitlements & writes in sets. */
export async function endTeamPlanForMembersInTx(tx: Tx, accountIds: readonly string[], teamId?: string): Promise<void> {
    const uniqueAccountIds = [...new Set(accountIds)];
    if (uniqueAccountIds.length === 0) return;
    const table = resolveLimitTable(await readHomeEffectiveEnv({ tx }));
    if (!table.ok || !table.config?.teams) return;
    const now = await readTransactionDatabaseTime(tx);
    const entitlements = await readAccountPlanEntitlementsInTx(tx, uniqueAccountIds, table, now);
    const writes: AccountPlanStateWriteEntry[] = [];
    const personalPlanAccountIds: string[] = [];
    for (const accountId of uniqueAccountIds) {
        const entitlement = entitlements.get(accountId);
        if (!entitlement?.team || (teamId !== undefined && entitlement.team.id !== teamId) || !entitlement.resolved.plan) continue;
        const { account } = entitlement;
        const personal = resolveAccountPlan({ account, table, now });
        if (account.planSource !== 'team' && personal.plan && personal.graceEndsAt === null) {
            // The effective plan changes even though the personal plan columns stay the same.
            personalPlanAccountIds.push(accountId);
            continue;
        }
        const previousEnd = entitlement.team.planEndsAt;
        writes.push({
            accountId,
            current: account,
            next: {
                plan: entitlement.resolved.plan.id,
                planSource: 'team',
                planEndsAt: previousEnd && previousEnd < now ? previousEnd : now,
                planRenews: false,
            },
        });
    }
    if (writes.length > 0) await writeAccountPlanStatesInTx(tx, writes);
    await markAccountsChangedForPlanInTx(tx, personalPlanAccountIds);
}

/** Starts ordinary plan grace before a withdrawal removes the Account's paid Team entitlement. */
export async function endTeamPlanForMemberInTx(tx: Tx, accountId: string, teamId?: string): Promise<void> {
    await endTeamPlanForMembersInTx(tx, [accountId], teamId);
}

/** SQL projection of the plan precedence, used to select eligible sweep rows in bounded batches. */
export function accountTierWhere(tier: string | null, table: ResolvedLimitTable, now: Date): Prisma.AccountWhereInput {
    const graceCutoff = paidTeamGraceCutoff(table, now);
    const inheritedPlanId = table.teamPlan?.id;
    const inheritedRank = inheritedPlanId ? table.planOrder.indexOf(inheritedPlanId) : -1;
    const paidMembership = inheritedPlanId && inheritedRank >= 0
        ? { status: 'active' as const, ...SEATED_TEAM_ROLE_WHERE, team: paidTeamWhere(graceCutoff) }
        : null;
    const base: Prisma.AccountWhereInput = {
        OR: [
            { plan: null },
            { plan: { in: table.planOrder.slice() }, planEndsAt: { lte: graceCutoff } },
            { plan: { in: table.planOrder.slice() }, planSource: { in: [...SANDBOX_PLAN_SOURCES] }, planEndsAt: { lte: now } },
        ],
    };
    if (tier === null) return {
        ...base,
        ...(paidMembership ? { teamMemberships: { none: paidMembership } } : {}),
    };
    const activePersonal: Prisma.AccountWhereInput[] = [
        { planEndsAt: null },
        { planEndsAt: { gt: now } },
    ];
    const personal: Prisma.AccountWhereInput = {
        plan: tier,
        OR: [
            ...activePersonal,
            { planEndsAt: { gt: graceCutoff }, OR: [{ planSource: null }, { planSource: { notIn: [...SANDBOX_PLAN_SOURCES] } }] },
        ],
    };
    if (!paidMembership) return personal;
    const livePaidMembership = { ...paidMembership, team: paidTeamWhere(now) };
    const withoutPaidMembership: Prisma.AccountWhereInput = { teamMemberships: { none: paidMembership } };
    const tierRank = table.planOrder.indexOf(tier);
    if (tier === inheritedPlanId) {
        return { OR: [personal, {
            teamMemberships: { some: paidMembership },
            OR: [
                { plan: null },
                { plan: { in: table.planOrder.slice() }, planEndsAt: { lte: now } },
                { plan: { in: table.planOrder.slice(0, inheritedRank) }, teamMemberships: { some: livePaidMembership } },
            ],
        }] };
    }
    if (tierRank >= 0 && tierRank < inheritedRank) {
        return { AND: [personal, { OR: [withoutPaidMembership, {
            OR: activePersonal, teamMemberships: { none: livePaidMembership },
        }] }] };
    }
    if (tierRank > inheritedRank) {
        return { AND: [personal, { OR: [...activePersonal, withoutPaidMembership] }] };
    }
    return personal;
}

export type AccountPlanLapseState =
    | Readonly<{ lapsed: false; planEndsAt: Date | null }>
    | Readonly<{ lapsed: true; lapsedAt: Date; reason: 'billing_blocked' | 'plan_expired' }>;

function deriveAccountPlanLapseStateFromEntitlement(
    row: Awaited<ReturnType<typeof readAccountEntitlementSqlRowsInTx>>[number],
    table: LimitTable,
    now: Date,
): AccountPlanLapseState {
    const { account, team, resolved } = resolveWinningAccountEntitlement(row, table, now);
    const winner = team ?? account;
    const winnerEndsAt = winner.planEndsAt;
    if (winner.planVoiceBillingBlocked === true) {
        const lapsedAt = winnerEndsAt && winnerEndsAt.getTime() <= now.getTime() ? winnerEndsAt : now;
        return { lapsed: true, lapsedAt, reason: 'billing_blocked' };
    }
    const hasPaidPlan = team !== null || account.plan !== null;
    if (hasPaidPlan) {
        const expired = resolved.graceEndsAt !== null
            || resolved.previousGraceEndsAt !== undefined
            || (winnerEndsAt !== null && winnerEndsAt.getTime() <= now.getTime());
        if (expired) {
            return { lapsed: true, lapsedAt: winnerEndsAt ?? now, reason: 'plan_expired' };
        }
        return { lapsed: false, planEndsAt: winnerEndsAt };
    }
    // When no configured teamPlan exists in the limit table, check if an unconfigured paid team row itself expired.
    if (row.teamId && row.teamPaidSeats !== null && row.teamPaidSeats > 0) {
        if (row.teamPlanVoiceBillingBlocked === true) {
            const lapsedAt = row.teamPlanEndsAt && row.teamPlanEndsAt.getTime() <= now.getTime() ? row.teamPlanEndsAt : now;
            return { lapsed: true, lapsedAt, reason: 'billing_blocked' };
        }
        if (row.teamPlanEndsAt !== null && row.teamPlanEndsAt.getTime() <= now.getTime()) {
            return { lapsed: true, lapsedAt: row.teamPlanEndsAt, reason: 'plan_expired' };
        }
        return { lapsed: false, planEndsAt: row.teamPlanEndsAt };
    }
    return { lapsed: false, planEndsAt: null };
}

/** Batch-resolves plan lapse state for a set of Accounts using the single canonical SQL Team-winner & entitlement owner. */
export async function readAccountsPlanLapseStateInTx(
    tx: Tx,
    accountIds: readonly string[],
    env: NodeJS.ProcessEnv,
    now: Date = new Date(),
): Promise<ReadonlyMap<string, AccountPlanLapseState>> {
    const result = new Map<string, AccountPlanLapseState>();
    const uniqueIds = [...new Set(accountIds)];
    if (uniqueIds.length === 0) return result;
    const table = resolveLimitTable(env, now);
    const freeFallbackIds: string[] = [];
    for (const chunk of portableQueryChunks({ values: uniqueIds, bindingsPerValue: 1, fixedBindings: 8 })) {
        const rows = await readAccountEntitlementSqlRowsInTx(tx, {
            table,
            now,
            accountIds: [...chunk],
            take: chunk.length,
        });
        for (const row of rows) {
            const state = deriveAccountPlanLapseStateFromEntitlement(row, table, now);
            result.set(row.accountId, state);
            if (!state.lapsed && state.planEndsAt === null && row.teamId === null && row.plan === null) {
                freeFallbackIds.push(row.accountId);
            }
        }
    }
    // Preserve Team-past-grace / billing-blocked lapse detection when winningTeamJoinSql excluded
    // a Team whose planEndsAt passed graceCutoff and the Account has no other active paid plan.
    if (freeFallbackIds.length > 0) {
        for (const chunk of portableQueryChunks({ values: freeFallbackIds, bindingsPerValue: 1, fixedBindings: 4 })) {
            const lapsedMemberships = await tx.teamMembership.findMany({
                where: {
                    accountId: { in: [...chunk] },
                    status: 'active',
                    ...SEATED_TEAM_ROLE_WHERE,
                    team: {
                        is: {
                            archivedAt: null,
                            paidSeats: { gt: 0 },
                            OR: [
                                { planVoiceBillingBlocked: true },
                                { planEndsAt: { lte: now } },
                            ],
                        },
                    },
                },
                select: {
                    accountId: true,
                    team: { select: { planEndsAt: true, planVoiceBillingBlocked: true } },
                },
            });
            for (const membership of lapsedMemberships) {
                const { team } = membership;
                const reason = team.planVoiceBillingBlocked ? 'billing_blocked' as const : 'plan_expired' as const;
                const lapsedAt = team.planEndsAt && team.planEndsAt.getTime() <= now.getTime() ? team.planEndsAt : now;
                const existing = result.get(membership.accountId);
                if (!existing?.lapsed || (existing.reason !== 'billing_blocked' && reason === 'billing_blocked')) {
                    result.set(membership.accountId, { lapsed: true, lapsedAt, reason });
                }
            }
        }
    }
    return result;
}

/** Resolves whether one Account's paid plan has lapsed (expired or billing-blocked). */
export async function readAccountPlanLapseStateInTx(
    tx: Tx,
    accountId: string,
    env: NodeJS.ProcessEnv,
    now: Date = new Date(),
): Promise<AccountPlanLapseState> {
    const map = await readAccountsPlanLapseStateInTx(tx, [accountId], env, now);
    return map.get(accountId) ?? { lapsed: false, planEndsAt: null };
}
