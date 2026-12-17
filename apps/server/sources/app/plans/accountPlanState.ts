import { markAccountChanged, markAccountsChanged } from "@/app/changes/markAccountChanged";
import { afterTx, type Tx } from "@/storage/inTx";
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

export async function writeTeamPlanStateInTx(
    tx: Tx,
    teamId: string,
    next: Readonly<{ paidSeats?: number; planEndsAt: Date | null; planVoiceBillingBlocked: boolean; planCancellationScheduled?: boolean }>,
): Promise<void> {
    const current = await tx.team.findUnique({
        where: { id: teamId }, select: { paidSeats: true, planEndsAt: true, planVoiceBillingBlocked: true, planCancellationScheduled: true },
    });
    if (!current) return;
    // A provider projection may leave seats with the pending admission owner.
    const changedEntitlement = (next.paidSeats !== undefined && next.paidSeats !== current.paidSeats)
        || !sameDate(next.planEndsAt, current.planEndsAt);
    const changedBillingBlocked = next.planVoiceBillingBlocked !== current.planVoiceBillingBlocked;
    const changedCancellation = next.planCancellationScheduled !== undefined
        && next.planCancellationScheduled !== current.planCancellationScheduled;
    if (!changedEntitlement && !changedBillingBlocked && !changedCancellation) return;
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
    const current = await tx.account.findUnique({
        where: { id: accountId },
        select: { plan: true, planSource: true, planEndsAt: true, planRenews: true, planVoiceBillingBlocked: true, supporterRing: true },
    });
    if (!current) return { changed: false };

    const data: { -readonly [K in keyof AccountPlanColumns]?: AccountPlanColumns[K] } = {};
    if (next.plan !== undefined && next.plan !== current.plan) data.plan = next.plan;
    if (next.planSource !== undefined && next.planSource !== current.planSource) data.planSource = next.planSource;
    if (next.planEndsAt !== undefined && !sameDate(next.planEndsAt, current.planEndsAt)) data.planEndsAt = next.planEndsAt;
    if (next.planRenews !== undefined && next.planRenews !== current.planRenews) data.planRenews = next.planRenews;
    if (next.planVoiceBillingBlocked !== undefined && next.planVoiceBillingBlocked !== current.planVoiceBillingBlocked) {
        data.planVoiceBillingBlocked = next.planVoiceBillingBlocked;
    }
    if (next.supporterRing !== undefined && next.supporterRing !== current.supporterRing) data.supporterRing = next.supporterRing;
    if (Object.keys(data).length === 0) return { changed: false };

    const changedEntitlement = data.plan !== undefined || data.planSource !== undefined || data.planEndsAt !== undefined;
    const changedBillingBlocked = data.planVoiceBillingBlocked !== undefined;
    if (changedEntitlement) await lockAlwaysOnCapacityInTx(tx, [accountId]);
    await tx.account.update({ where: { id: accountId }, data, select: { id: true } });
    if (changedEntitlement) await resumeParkedHomeMonitorsInTx(tx, [accountId]);
    if (changedEntitlement || changedBillingBlocked) afterTx(tx, () => { emitHostedPresetWake({ kind: 'lifecycle' }); });
    // Billing can change the Supporter grant in the same transaction. Its hint requires a Plan
    // wake even when the ring is the only changed Account column.
    if (!hints && data.supporterRing !== undefined && Object.keys(data).length === 1) {
        await markAccountChanged(tx, { accountId, kind: 'account', entityId: 'self', hint: { supporterRing: true } });
    } else {
        await markAccountChangedForPlanInTx(tx, accountId, data.supporterRing === undefined ? hints : { supporterRing: true });
    }
    return { changed: true };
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
    await markAccountsChanged(tx, {
        accountIds,
        kind: "account",
        entityId: ACCOUNT_PLAN_CHANGE_ENTITY_ID,
        hint: { plan: true, ...hints },
    });
}
