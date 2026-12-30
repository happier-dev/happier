import { isDeepStrictEqual } from 'node:util';
import type { HomePlansEditorPreviewV1Schema } from '@happier-dev/protocol/home/governance';
import { PlansConfigV1Schema, SERVER_MONITOR_ADD_ON_PACK_SIZE, type AccountLimitsV1, type PlansConfigV1 } from '@happier-dev/protocol/plans/accountPlanV1';

import { effectivePinnedSessionsLimit } from '@happier-dev/protocol/sessions/organization/constants';

import type { output } from 'zod/mini';

import type { Tx } from '@/storage/inTx';
import { storageSql, storedDateTimestamp } from '@/storage/storageSql';

import { resolveAccountPlan, resolveLimitTable, resolveLimitTableForConfig, resolveTeamPlanLimits } from './accountLimits';
import { readAccountPlanAddOnsBatchInTx } from './accountPlanAddOns';
import { accountTierWhere, countAccountsManagedServersInTx, countAccountsServerMonitorsInTx, resolveAlwaysOnPlan } from './accountPlanEntitlement';
import { paidTeamGraceCutoff, winningTeamJoinSql } from './accountEntitlementSql';

export type PlanConfigImpact = output<typeof HomePlansEditorPreviewV1Schema>['impact'];

type PlanImpact = Extract<PlanConfigImpact, { status: 'ok' }>['plans'][number];

function limitsForImpact(limits: AccountLimitsV1) {
    return { ...limits, pinnedSessions: effectivePinnedSessionsLimit(limits.pinnedSessions) };
}

function immutablePlanFacts(config: PlansConfigV1) {
    const { maxActiveSubscribers: _teamIntake, ...teamFacts } = config.teams ?? {};
    return { v: config.v, plans: config.plans.map(({ id, name, prices }) => ({ id, name, prices })),
        teams: config.teams && teamFacts, supporter: config.supporter, alwaysOn: config.alwaysOn, portalUrl: config.portalUrl };
}

/** Read-only preview; the Apply owner can use the same validated candidate and impact facts. */
export async function previewPlanConfigImpactInTx(tx: Tx, input: Readonly<{
    env: NodeJS.ProcessEnv; candidate: PlansConfigV1; now: Date;
}>): Promise<PlanConfigImpact> {
    const table = resolveLimitTable(input.env, input.now);
    if (!table.ok || !table.config) return { status: 'unavailable' };
    const parsed = PlansConfigV1Schema.safeParse(input.candidate);
    if (!parsed.success || !isDeepStrictEqual(immutablePlanFacts(parsed.data), immutablePlanFacts(table.config))) {
        return { status: 'invalid' };
    }
    const candidateTable = resolveLimitTableForConfig(input.env, parsed.data);
    if (!candidateTable.ok) return { status: 'invalid' };
    const graceChanged = table.graceDays !== candidateTable.graceDays;
    const plans: PlanImpact[] = [];
    let affectedAccounts = 0;
    const alwaysOn = {
        managedServers: { enrolled: 0, overLimit: 0 },
        serverMonitors: { configured: 0, overLimit: 0 },
    };
    const { sql, identifier: id } = storageSql();
    type ChangedPlanEntry = {
        planId: string;
        changedLimits: string[];
        alwaysOnCapacityChanged: boolean;
        affectedTeams: number;
        affectedAccounts: number;
    };
    const changedPlans: ChangedPlanEntry[] = [];
    for (const planId of table.planOrder) {
        const currentPlan = table.plans.get(planId)!;
        const proposedPlan = candidateTable.plans.get(planId)!;
        const currentLimits = limitsForImpact(currentPlan.limits);
        const proposedLimits = limitsForImpact(proposedPlan.limits);
        const changedLimits = [...new Set([...Object.keys(currentLimits), ...Object.keys(proposedLimits)])]
            .filter(key => !isDeepStrictEqual(currentLimits[key as keyof AccountLimitsV1],
                proposedLimits[key as keyof AccountLimitsV1]));
        if (changedLimits.length === 0 && !graceChanged) continue;
        // The review presents both enrollment counts whenever Always-On capacity is affected.
        const alwaysOnCapacityChanged = graceChanged
            || currentPlan.limits.includedManagedServers !== proposedPlan.limits.includedManagedServers
            || currentPlan.limits.includedServerMonitors !== proposedPlan.limits.includedServerMonitors;
        let affectedTeams = 0;
        if (table.config.teams?.limitsFromPlanId === planId) {
            let teamCursor: string | undefined;
            const widestGrace = candidateTable.graceDays > table.graceDays ? candidateTable : table;
            for (;;) {
                const teams = await tx.team.findMany({ where: {
                    archivedAt: null, paidSeats: { gt: 0 },
                    OR: [{ planEndsAt: null }, { planEndsAt: { gt: paidTeamGraceCutoff(widestGrace, input.now) } }],
                    ...(teamCursor ? { id: { gt: teamCursor } } : {}),
                }, select: { id: true, planEndsAt: true }, orderBy: { id: 'asc' }, take: 200 });
                if (teams.length === 0) break;
                teamCursor = teams.at(-1)?.id;
                for (const team of teams) {
                    const current = resolveTeamPlanLimits(table, team.planEndsAt, input.now);
                    const proposed = resolveTeamPlanLimits(candidateTable, team.planEndsAt, input.now);
                    if (!isDeepStrictEqual(current && limitsForImpact(current.limits), proposed && limitsForImpact(proposed.limits))
                        || !isDeepStrictEqual(current?.graceEndsAt, proposed?.graceEndsAt)) affectedTeams++;
                }
            }
        }
        changedPlans.push({
            planId,
            changedLimits,
            alwaysOnCapacityChanged,
            affectedTeams,
            affectedAccounts: 0,
        });
    }

    if (changedPlans.length > 0) {
        const changedPlanById = new Map(changedPlans.map(entry => [entry.planId, entry]));
        const tierWhereArms = changedPlans.flatMap(({ planId }) => [
            accountTierWhere(planId, table, input.now),
            ...(graceChanged ? [accountTierWhere(planId, candidateTable, input.now)] : []),
        ]);
        const seenAccounts = new Set<string>();
        let cursor: string | undefined;
        for (;;) {
            const accounts = await tx.account.findMany({ where: {
                AND: [
                    { OR: tierWhereArms },
                    ...(cursor ? [{ id: { gt: cursor } }] : []),
                ],
            }, select: { id: true }, orderBy: { id: 'asc' }, take: 200 });
            if (accounts.length === 0) break;
            const accountIds = accounts.map(account => account.id);
            cursor = accountIds.at(-1);
            const readRows = (sourceTable: typeof table) => tx.$queryRaw<Array<{ accountId: string; plan: string | null;
                    planSource: string | null; planEndsAt: Date | bigint | number | string | null;
                    teamId: string | null; teamPlanEndsAt: Date | bigint | number | string | null }>>(sql.sql`
                    SELECT account.${id('id')} AS ${id('accountId')}, account.${id('plan')},
                        account.${id('planSource')}, account.${id('planEndsAt')},
                        ${sourceTable.config?.teams ? sql.sql`candidate.${id('id')}` : sql.sql`NULL`} AS ${id('teamId')},
                        ${sourceTable.config?.teams ? sql.sql`candidate.${id('planEndsAt')}` : sql.sql`NULL`} AS ${id('teamPlanEndsAt')}
                    FROM ${id('Account')} account ${winningTeamJoinSql(sourceTable, input.now)}
                    WHERE account.${id('id')} IN (${sql.join(accountIds)})`);
            // Queries inside one Prisma tx share one connection; run sequentially (never Promise.all in tx).
            const rows = await readRows(table);
            const proposedRows = graceChanged ? await readRows(candidateTable) : null;
            const proposedById = new Map((proposedRows ?? rows).map(row => [row.accountId, row]));

            type AlwaysOnImpactCandidate = Readonly<{
                accountId: string;
                current: ReturnType<typeof resolveAccountPlan>;
                proposed: ReturnType<typeof resolveAccountPlan>;
            }>;
            const alwaysOnCandidates: AlwaysOnImpactCandidate[] = [];

            for (const row of rows) {
                const proposedRow = proposedById.get(row.accountId);
                if (!proposedRow) continue;
                const resolve = (source: typeof row, sourceTable: typeof table) => {
                    if (source.teamId) {
                        const team = resolveTeamPlanLimits(sourceTable, source.teamPlanEndsAt === null
                            ? null : new Date(storedDateTimestamp(source.teamPlanEndsAt)), input.now);
                        if (team) return team;
                    }
                    return resolveAccountPlan({ account: {
                        plan: source.plan,
                        planSource: source.planSource,
                        planEndsAt: source.planEndsAt === null ? null : new Date(storedDateTimestamp(source.planEndsAt)),
                    }, table: sourceTable, now: input.now });
                };
                const current = resolve(row, table);
                const proposed = resolve(proposedRow, candidateTable);
                if (isDeepStrictEqual(limitsForImpact(current.limits), limitsForImpact(proposed.limits))
                    && isDeepStrictEqual(current.graceEndsAt, proposed.graceEndsAt)) continue;

                const matchingPlans: ChangedPlanEntry[] = [];
                const currentEntry = current.plan ? changedPlanById.get(current.plan.id) : undefined;
                const proposedEntry = proposed.plan ? changedPlanById.get(proposed.plan.id) : undefined;
                if (currentEntry) matchingPlans.push(currentEntry);
                if (proposedEntry && proposedEntry !== currentEntry) matchingPlans.push(proposedEntry);
                if (matchingPlans.length === 0) continue;

                for (const entry of matchingPlans) {
                    entry.affectedAccounts++;
                }
                if (!seenAccounts.has(row.accountId)) {
                    seenAccounts.add(row.accountId);
                    // Preserve exact first-matching-plan semantics for Always-On enrollment accounting.
                    const firstMatchingPlan = changedPlans.find(
                        entry => entry.planId === current.plan?.id || entry.planId === proposed.plan?.id,
                    );
                    if (firstMatchingPlan?.alwaysOnCapacityChanged) {
                        alwaysOnCandidates.push({ accountId: row.accountId, current, proposed });
                    }
                }
            }

            if (alwaysOnCandidates.length > 0) {
                const alwaysOnAccountIds = alwaysOnCandidates.map(entry => entry.accountId);
                const addOns = await readAccountPlanAddOnsBatchInTx(tx, alwaysOnAccountIds, table.config.alwaysOn);
                const machines = await countAccountsManagedServersInTx(tx, alwaysOnAccountIds);
                const monitors = await countAccountsServerMonitorsInTx(tx, alwaysOnAccountIds);
                for (const { accountId, current, proposed } of alwaysOnCandidates) {
                    const currentStatus = resolveAlwaysOnPlan(table, current.plan, current.graceEndsAt);
                    const nextStatus = resolveAlwaysOnPlan(candidateTable, proposed.plan, proposed.graceEndsAt);
                    const purchased = addOns.get(accountId);
                    const managedCount = machines.get(accountId) ?? 0;
                    const monitorCount = monitors.get(accountId) ?? 0;
                    const managedUnits = purchased?.managedServers?.units ?? 0;
                    const monitorUnits = purchased?.serverMonitors?.units ?? 0;
                    const oldManaged = (current.limits.includedManagedServers ?? 0)
                        + (currentStatus.status === 'active' ? managedUnits : 0);
                    const newManaged = (proposed.limits.includedManagedServers ?? 0)
                        + (nextStatus.status === 'active' ? managedUnits : 0);
                    const oldMonitors = (current.limits.includedServerMonitors ?? 0)
                        + (currentStatus.status === 'active' ? monitorUnits * SERVER_MONITOR_ADD_ON_PACK_SIZE : 0);
                    const newMonitors = (proposed.limits.includedServerMonitors ?? 0)
                        + (nextStatus.status === 'active' ? monitorUnits * SERVER_MONITOR_ADD_ON_PACK_SIZE : 0);
                    alwaysOn.managedServers.enrolled += managedCount;
                    alwaysOn.serverMonitors.configured += monitorCount;
                    alwaysOn.managedServers.overLimit += Math.max(0,
                        Math.max(0, managedCount - newManaged) - Math.max(0, managedCount - oldManaged));
                    alwaysOn.serverMonitors.overLimit += Math.max(0,
                        Math.max(0, monitorCount - newMonitors) - Math.max(0, monitorCount - oldMonitors));
                }
            }
        }
        affectedAccounts = seenAccounts.size;
        for (const entry of changedPlans) {
            plans.push({
                planId: entry.planId,
                changedLimits: entry.changedLimits,
                affectedAccounts: entry.affectedAccounts,
                affectedTeams: entry.affectedTeams,
            });
        }
    }
    return { status: 'ok', affectedAccounts, graceChanged, plans, alwaysOn };
}
