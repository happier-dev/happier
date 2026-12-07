import { isDeepStrictEqual } from 'node:util';
import type { HomePlansEditorPreviewV1Schema } from '@happier-dev/protocol/home/governance';
import { PlansConfigV1Schema, SERVER_MONITOR_ADD_ON_PACK_SIZE, type PlansConfigV1 } from '@happier-dev/protocol/plans/accountPlanV1';

import type { output } from 'zod/mini';

import type { Tx } from '@/storage/inTx';
import { storageSql, storedDateTimestamp } from '@/storage/storageSql';

import { resolveAccountPlan, resolveLimitTable } from './accountLimits';
import { readAccountPlanAddOnsBatchInTx } from './accountPlanAddOns';
import { accountTierWhere, countAccountsManagedServersInTx, countAccountsServerMonitorsInTx, resolveAlwaysOnPlan } from './accountPlanEntitlement';
import { paidTeamGraceCutoff, winningTeamJoinSql } from './accountEntitlementSql';

export type PlanConfigImpact = output<typeof HomePlansEditorPreviewV1Schema>['impact'];

type PlanImpact = Extract<PlanConfigImpact, { status: 'ok' }>['plans'][number];

function immutablePlanFacts(config: PlansConfigV1) {
    return { v: config.v, plans: config.plans.map(({ id, name, prices }) => ({ id, name, prices })),
        teams: config.teams, supporter: config.supporter, alwaysOn: config.alwaysOn, portalUrl: config.portalUrl };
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
    const candidateTable = resolveLimitTable({ ...input.env, HAPPIER_PLANS__CONFIG: JSON.stringify(parsed.data),
        HAPPIER_PLANS__OVERRIDES: undefined }, input.now);
    if (!candidateTable.ok) return { status: 'invalid' };
    const graceChanged = table.graceDays !== candidateTable.graceDays;
    const plans: PlanImpact[] = [];
    let affectedAccounts = 0;
    const alwaysOn = {
        managedServers: { enrolled: 0, overLimit: 0 },
        serverMonitors: { configured: 0, overLimit: 0 },
    };
    const { sql, identifier: id } = storageSql();
    const seenAccounts = new Set<string>();
    for (const planId of table.planOrder) {
        const currentPlan = table.plans.get(planId)!;
        const proposedPlan = candidateTable.plans.get(planId)!;
        const changedLimits = [...new Set([...Object.keys(currentPlan.limits), ...Object.keys(proposedPlan.limits)])]
            .filter(key => !isDeepStrictEqual(currentPlan.limits[key as keyof typeof currentPlan.limits],
                proposedPlan.limits[key as keyof typeof proposedPlan.limits]));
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
                    const current = resolveAccountPlan({ account: { plan: planId, planEndsAt: team.planEndsAt },
                        table, now: input.now });
                    const proposed = resolveAccountPlan({ account: { plan: planId, planEndsAt: team.planEndsAt },
                        table: candidateTable, now: input.now });
                    if (!isDeepStrictEqual(current.limits, proposed.limits)
                        || !isDeepStrictEqual(current.graceEndsAt, proposed.graceEndsAt)) affectedTeams++;
                }
            }
        }
        let count = 0;
        let cursor: string | undefined;
        for (;;) {
            const accounts = await tx.account.findMany({ where: {
                AND: [
                    { OR: [accountTierWhere(planId, table, input.now),
                        ...(graceChanged ? [accountTierWhere(planId, candidateTable, input.now)] : [])] },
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
            const [rows, proposedRows, addOns, machines, monitors] = await Promise.all([
                readRows(table),
                graceChanged ? readRows(candidateTable) : Promise.resolve(null),
                alwaysOnCapacityChanged
                    ? readAccountPlanAddOnsBatchInTx(tx, accountIds, table.config.alwaysOn) : null,
                alwaysOnCapacityChanged ? countAccountsManagedServersInTx(tx, accountIds) : null,
                alwaysOnCapacityChanged ? countAccountsServerMonitorsInTx(tx, accountIds) : null,
            ]);
            const proposedById = new Map((proposedRows ?? rows).map(row => [row.accountId, row]));
            for (const row of rows) {
                const proposedRow = proposedById.get(row.accountId);
                if (!proposedRow) continue;
                const resolve = (source: typeof row, sourceTable: typeof table) => {
                    const planEndsAt = source.teamId ? source.teamPlanEndsAt : source.planEndsAt;
                    return resolveAccountPlan({ account: {
                        plan: source.teamId ? sourceTable.config?.teams?.limitsFromPlanId ?? null : source.plan,
                        planSource: source.teamId ? null : source.planSource,
                        planEndsAt: planEndsAt === null ? null : new Date(storedDateTimestamp(planEndsAt)),
                    }, table: sourceTable, now: input.now });
                };
                const current = resolve(row, table);
                const proposed = resolve(proposedRow, candidateTable);
                if (current.plan?.id !== planId && proposed.plan?.id !== planId) continue;
                if (isDeepStrictEqual(current.limits, proposed.limits)
                    && isDeepStrictEqual(current.graceEndsAt, proposed.graceEndsAt)) continue;
                count++;
                const currentStatus = resolveAlwaysOnPlan(table, current.plan, current.graceEndsAt);
                const nextStatus = resolveAlwaysOnPlan(candidateTable, proposed.plan, proposed.graceEndsAt);
                const purchased = addOns?.get(row.accountId);
                const managedCount = machines?.get(row.accountId) ?? 0;
                const monitorCount = monitors?.get(row.accountId) ?? 0;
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
                if (!seenAccounts.has(row.accountId)) {
                    seenAccounts.add(row.accountId);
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
        plans.push({ planId, changedLimits, affectedAccounts: count, affectedTeams });
    }
    return { status: 'ok', affectedAccounts, graceChanged, plans, alwaysOn };
}
