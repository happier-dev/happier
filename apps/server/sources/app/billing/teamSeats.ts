
import type { Tx } from "@/storage/inTx";
import { SEATED_TEAM_ROLE_WHERE } from "@/app/teams/memberships/effectiveMembership";

import { schedulePolarQuantitySyncInTx } from "./polarSubscriptionQuantity";

/** Marks the subscription an approval was given for. Consent to buy stands apart, in the request's purchaseAgreed. */
const TEAM_SEAT_APPROVAL_SUBSCRIPTION_PREFIX = "automatic:";

/** Without a known subscription there is nothing to record with the approval. */
export function writeTeamSeatApprovalSubscription(subscriptionId: string | null | undefined): string | null {
    return subscriptionId ? `${TEAM_SEAT_APPROVAL_SUBSCRIPTION_PREFIX}${subscriptionId}` : null;
}

export function readTeamSeatApprovalSubscriptionId(purchaseShown: string | null): string | null {
    if (!purchaseShown?.startsWith(TEAM_SEAT_APPROVAL_SUBSCRIPTION_PREFIX)) return null;
    return purchaseShown.slice(TEAM_SEAT_APPROVAL_SUBSCRIPTION_PREFIX.length) || null;
}

export function countActiveTeamSeats(
    dbReader: Pick<Tx, "teamMembership">, teamId: string, exceptAccountId?: string,
): Promise<number> {
    return dbReader.teamMembership.count({ where: { teamId, status: "active", ...SEATED_TEAM_ROLE_WHERE,
        ...(exceptAccountId !== undefined && { accountId: { not: exceptAccountId } }) } });
}

/**
 * Canonical Polar Team subscription unit count. Team Free covers up to `freeSeats` (3) members;
 * once upgraded to the paid Team SKU ($24/seat/mo, `freeSeats = 0` on paid Team), every active
 * seated role is billed (minimum 1 seat), while guests do not consume paid seats.
 *
 * Required Polar product setup: flat per-seat monthly subscription (`metadata.happier_kind = "team"`,
 * `$24/seat/month`, unit-based via Polar 2026-10 API).
 */
export function resolveTeamSubscriptionUnits(activeSeats: number): number {
    return Math.max(1, activeSeats);
}

export function scheduleTeamSeatSyncInTx(tx: Tx, teamId: string): void {
    schedulePolarQuantitySyncInTx(
        tx,
        `team:${teamId}`,
        async ({ env, polar }) => {
            const { reconcileTeamBilling } = await import("./reconcileTeamBilling");
            await reconcileTeamBilling(teamId, { env, polar, membershipChanged: true });
        },
        { teamId },
    );
}

/** Requests are confirmed one at a time, oldest first: a new one or the Team's reconcile also picks up one Polar failed on. */
export async function scheduleNextTeamSeatConfirmationInTx(tx: Tx, teamId: string): Promise<boolean> {
    const next = await tx.teamSeatRequest.findFirst({
        where: { teamId, status: "pending_confirmation" },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { id: true },
    });
    if (next) schedulePendingTeamSeatConfirmationInTx(tx, { teamId, requestId: next.id });
    return next !== null;
}

/** An approved request was withdrawn: a seat Polar may already hold goes to the next approved person, or comes off the bill. */
export async function scheduleReleasedTeamSeatInTx(tx: Tx, teamId: string): Promise<void> {
    if (!await scheduleNextTeamSeatConfirmationInTx(tx, teamId)) scheduleTeamSeatSyncInTx(tx, teamId);
}

/** Auto-approved requests attempt provider confirmation after their queue write commits. */
function schedulePendingTeamSeatConfirmationInTx(
    tx: Tx, input: Readonly<{ teamId: string; requestId: string }>,
): void {
    schedulePolarQuantitySyncInTx(
        tx,
        `team-seat:${input.requestId}`,
        async ({ env, polar }) => {
            const { confirmPendingTeamSeatRequest } = await import("./reconcileTeamBilling");
            const result = await confirmPendingTeamSeatRequest({ ...input, env, polar });
            if (!result.ok && result.reason !== "waiting_for_prior_request" && result.reason !== "purchase_not_agreed"
                && result.reason !== "approved_for_earlier_plan") {
                throw new Error(`Team seat confirmation remains pending: ${result.reason}`);
            }
        },
        input,
    );
}
