import { markAccountChangesBatch } from "@/app/changes/markAccountChanged";
import { afterTx, type Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { ACCOUNT_PLAN_CHANGE_ENTITY_ID, SANDBOX_PLAN_SOURCES, type AccountPlanSource } from "@happier-dev/protocol/plans/accountPlanV1";
import { emitHostedPresetWake } from "@/app/automations/automationScheduleWake";
import { publishTeamChangedInTx } from "@/app/teams/teamChanges";
import { resumeParkedHomeMonitorsInTx } from "@/app/workers/homeMonitorWake";
import { lockAlwaysOnCapacityInTx } from "./accountPlanAddOns";

export type { AccountPlanSource } from "@happier-dev/protocol/plans/accountPlanV1";
export { SANDBOX_PLAN_SOURCES } from "@happier-dev/protocol/plans/accountPlanV1";

export function isSandboxPlanSource(source: string | null | undefined): boolean {
    return SANDBOX_PLAN_SOURCES.some((candidate) => candidate === source);
}

export type AccountPlanColumns = Readonly<{
    plan: string | null;
    planSource: AccountPlanSource | null;
    planEndsAt: Date | null;
    planRenews: boolean;
    planVoiceBillingBlocked: boolean;
    supporterRing: boolean;
}>;

function sameDate(left: Date | null, right: Date | null): boolean {
    return (left?.getTime() ?? null) === (right?.getTime() ?? null);
}

export function readTeamPlanStateInTx(tx: Tx, teamId: string) {
    return tx.team.findUnique({
        where: { id: teamId }, select: {
            paidSeats: true, planEndsAt: true, planVoiceBillingBlocked: true, planCancellationScheduled: true,
            planSubscriptionId: true,
        },
    });
}

export type TeamPlanState = NonNullable<Awaited<ReturnType<typeof readTeamPlanStateInTx>>>;

export async function writeTeamPlanStateInTx(
    tx: Tx,
    teamId: string,
    next: Readonly<{
        paidSeats?: number; planEndsAt: Date | null; planVoiceBillingBlocked: boolean;
        planCancellationScheduled?: boolean; planSubscriptionId?: string | null;
    }>,
    options?: Readonly<{
        billingQuantityChanged?: boolean;
        current?: TeamPlanState;
    }>,
): Promise<void> {
    const current = options?.current ?? await readTeamPlanStateInTx(tx, teamId);
    if (!current) return;
    // A provider projection may leave seats with the pending admission owner.
    const changedEntitlement = (next.paidSeats !== undefined && next.paidSeats !== current.paidSeats)
        || !sameDate(next.planEndsAt, current.planEndsAt);
    const changedBillingBlocked = next.planVoiceBillingBlocked !== current.planVoiceBillingBlocked;
    const changedCancellation = next.planCancellationScheduled !== undefined
        && next.planCancellationScheduled !== current.planCancellationScheduled;
    const changedSubscription = next.planSubscriptionId !== undefined && next.planSubscriptionId !== current.planSubscriptionId;
    if (!changedEntitlement && !changedBillingBlocked && !changedCancellation) {
        if (changedSubscription) {
            await tx.team.update({ where: { id: teamId }, data: { planSubscriptionId: next.planSubscriptionId }, select: { id: true } });
        }
        if (changedSubscription || options?.billingQuantityChanged) {
            await publishTeamChangedInTx(tx, { teamId, discussions: "unchanged" });
        }
        return;
    }
    const accounts = await tx.teamMembership.findMany({
        where: { teamId, status: "active" }, select: { accountId: true },
    });
    const accountIds = accounts.map(({ accountId }) => accountId);
    if (changedEntitlement) await lockAlwaysOnCapacityInTx(tx, accountIds);
    await tx.team.update({ where: { id: teamId }, data: next, select: { id: true } });
    if (changedEntitlement) await resumeParkedHomeMonitorsInTx(tx, accountIds);
    if (changedEntitlement || changedBillingBlocked) afterTx(tx, () => { emitHostedPresetWake({ kind: 'lifecycle' }); });
    await publishTeamChangedInTx(tx, { teamId });
    await markAccountsChangedForPlanInTx(tx, accountIds);
}

export type AccountPlanStateSnapshot = Readonly<{
    plan: string | null;
    planSource: string | null;
    planEndsAt: Date | null;
    planRenews: boolean;
    planVoiceBillingBlocked?: boolean;
    supporterRing: boolean;
}>;

export type AccountPlanStateWriteEntry = Readonly<{
    accountId: string;
    next: Partial<AccountPlanColumns>;
    /** Already-read Account columns from this exact transaction; avoids a redundant re-SELECT. */
    current?: AccountPlanStateSnapshot;
    hints?: PlanChangeHints;
}>;

const ACCOUNT_PLAN_COLUMNS_SELECT = {
    id: true,
    plan: true,
    planSource: true,
    planEndsAt: true,
    planRenews: true,
    planVoiceBillingBlocked: true,
    supporterRing: true,
} as const;

function diffAccountPlanColumns(
    current: AccountPlanStateSnapshot,
    next: Partial<AccountPlanColumns>,
): { -readonly [K in keyof AccountPlanColumns]?: AccountPlanColumns[K] } {
    const data: { -readonly [K in keyof AccountPlanColumns]?: AccountPlanColumns[K] } = {};
    if (next.plan !== undefined && next.plan !== current.plan) data.plan = next.plan;
    if (next.planSource !== undefined && next.planSource !== current.planSource) data.planSource = next.planSource;
    if (next.planEndsAt !== undefined && !sameDate(next.planEndsAt, current.planEndsAt)) data.planEndsAt = next.planEndsAt;
    if (next.planRenews !== undefined && next.planRenews !== current.planRenews) data.planRenews = next.planRenews;
    if (next.planVoiceBillingBlocked !== undefined && next.planVoiceBillingBlocked !== current.planVoiceBillingBlocked) {
        data.planVoiceBillingBlocked = next.planVoiceBillingBlocked;
    }
    if (next.supporterRing !== undefined && next.supporterRing !== current.supporterRing) data.supporterRing = next.supporterRing;
    return data;
}

/**
 * Canonical batched writer of Account plan columns and ring consent.
 *
 * Reads only Accounts whose current columns were not already captured in this transaction,
 * diffs every row through one rule, locks capacity once, groups identical column mutations
 * into chunked `updateMany` statements, and publishes monitors/wakes/AccountChanges once.
 */
export async function writeAccountPlanStatesInTx(
    tx: Tx,
    entries: readonly AccountPlanStateWriteEntry[],
): Promise<Readonly<{ changedAccountIds: readonly string[] }>> {
    if (entries.length === 0) return { changedAccountIds: [] };

    const missingAccountIds = [...new Set(
        entries
            .filter((entry) => entry.current === undefined || (entry.next.planVoiceBillingBlocked !== undefined && entry.current.planVoiceBillingBlocked === undefined))
            .map((entry) => entry.accountId),
    )];
    const loadedById = new Map<string, AccountPlanStateSnapshot>();
    for (const chunk of portableQueryChunks({ values: missingAccountIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        const rows = await tx.account.findMany({
            where: { id: { in: [...chunk] } },
            select: ACCOUNT_PLAN_COLUMNS_SELECT,
        });
        for (const row of rows) loadedById.set(row.id, row);
    }

    const changedAccountIds: string[] = [];
    const entitlementChangedIds: string[] = [];
    let wakeNeeded = false;
    const selfOnlyRingIds: string[] = [];
    const planChangePlainIds: string[] = [];
    const planChangeWithRingIds: string[] = [];
    const updatesByDataKey = new Map<string, { data: Partial<AccountPlanColumns>; accountIds: string[] }>();

    for (const entry of entries) {
        const current = loadedById.get(entry.accountId) ?? entry.current;
        if (!current) continue;
        const data = diffAccountPlanColumns(current, entry.next);
        const changedKeys = Object.keys(data);
        if (changedKeys.length === 0) continue;

        changedAccountIds.push(entry.accountId);
        const changedEntitlement = data.plan !== undefined || data.planSource !== undefined || data.planEndsAt !== undefined;
        const changedBillingBlocked = data.planVoiceBillingBlocked !== undefined;
        if (changedEntitlement) entitlementChangedIds.push(entry.accountId);
        if (changedEntitlement || changedBillingBlocked) wakeNeeded = true;

        // diffAccountPlanColumns builds keys in a fixed order; JSON.stringify keeps absent properties distinct from explicit null.
        const key = JSON.stringify(data);
        const bucket = updatesByDataKey.get(key);
        if (bucket) bucket.accountIds.push(entry.accountId);
        else updatesByDataKey.set(key, { data, accountIds: [entry.accountId] });

        // Billing can change the Supporter grant in the same transaction. Its hint requires a Plan
        // wake even when the ring is the only changed Account column.
        if (!entry.hints && data.supporterRing !== undefined && changedKeys.length === 1) {
            selfOnlyRingIds.push(entry.accountId);
        } else if (data.supporterRing !== undefined || entry.hints?.supporterRing === true) {
            planChangeWithRingIds.push(entry.accountId);
        } else {
            planChangePlainIds.push(entry.accountId);
        }
    }

    if (changedAccountIds.length === 0) return { changedAccountIds: [] };

    if (entitlementChangedIds.length > 0) await lockAlwaysOnCapacityInTx(tx, entitlementChangedIds);
    for (const { data, accountIds } of updatesByDataKey.values()) {
        const uniqueIds = [...new Set(accountIds)];
        if (uniqueIds.length === 1) {
            await tx.account.update({ where: { id: uniqueIds[0]! }, data, select: { id: true } });
        } else {
            const fixedBindings = Object.keys(data).length + 2;
            for (const chunk of portableQueryChunks({ values: uniqueIds, bindingsPerValue: 1, fixedBindings })) {
                await tx.account.updateMany({ where: { id: { in: [...chunk] } }, data });
            }
        }
    }
    if (entitlementChangedIds.length > 0) await resumeParkedHomeMonitorsInTx(tx, entitlementChangedIds);
    if (wakeNeeded) afterTx(tx, () => { emitHostedPresetWake({ kind: 'lifecycle' }); });

    if (selfOnlyRingIds.length > 0) {
        await markAccountChangesBatch(tx, [{
            accountIds: [...new Set(selfOnlyRingIds)],
            entityId: 'self',
            hint: { supporterRing: true },
        }]);
    }
    if (planChangePlainIds.length > 0) {
        await markAccountsChangedForPlanInTx(tx, planChangePlainIds);
    }
    if (planChangeWithRingIds.length > 0) {
        await markAccountsChangedForPlanInTx(tx, planChangeWithRingIds, { supporterRing: true });
    }
    return { changedAccountIds };
}

/**
 * The only writer of an Account's plan columns and ring consent.
 *
 * Compares the requested columns with the stored row and writes only real differences: a replayed
 * provider webhook, or several provider events for one change, write nothing and publish nothing.
 * A real change writes once and wakes clients after commit through one Account change.
 * A ring-only consent write uses the Profile (`self`) key. Plan and grant changes use the `plan` key.
 */
export async function writeAccountPlanStateInTx(
    tx: Tx,
    accountId: string,
    next: Partial<AccountPlanColumns>,
    hints?: PlanChangeHints,
): Promise<Readonly<{ changed: boolean }>> {
    const result = await writeAccountPlanStatesInTx(tx, [{ accountId, next, hints }]);
    return { changed: result.changedAccountIds.length > 0 };
}

/**
 * Records the plan `AccountChange` and pushes it after commit. Also used when the Account's
 * supporter record changes, since `GET /v1/account/plan` carries the supporter facts.
 */
type PlanChangeHints = Readonly<{ supporterRing?: true }>;

export async function markAccountChangedForPlanInTx(tx: Tx, accountId: string, hints?: PlanChangeHints): Promise<void> {
    await markAccountsChangedForPlanInTx(tx, [accountId], hints);
}

export async function markAccountsChangedForPlanInTx(tx: Tx, accountIds: readonly string[], hints?: PlanChangeHints): Promise<void> {
    const uniqueAccountIds = [...new Set(accountIds)];
    if (uniqueAccountIds.length === 0) return;
    await markAccountChangesBatch(tx, [{
        accountIds: uniqueAccountIds,
        entityId: ACCOUNT_PLAN_CHANGE_ENTITY_ID,
        hint: { plan: true, ...hints },
    }]);
}
