import type { Tx } from "@/storage/inTx";

import { schedulePolarQuantitySyncInTx } from "./polarSubscriptionQuantity";

export function countActiveTeamSeats(dbReader: Pick<Tx, "teamMembership">, teamId: string): Promise<number> {
    return dbReader.teamMembership.count({ where: { teamId, status: "active" } });
}

/**
 * Canonical Polar Team subscription unit count. Team Free covers up to `freeSeats` (3) members;
 * once upgraded to the paid Team SKU ($24/seat/mo, `freeSeats = 0` on paid Team), every active
 * member is billed (minimum 1 seat), so no live paid Team can ever settle at $0.
 *
 * Required Polar product setup: flat per-seat monthly subscription (`metadata.happier_kind = "team"`,
 * `$24/seat/month`, unit-based via Polar 2026-10 API).
 */
export function resolveTeamSubscriptionUnits(activeSeats: number): number {
    return Math.max(1, activeSeats);
}

/**
 * Team checkout fails closed unless a positive monthly-only seat price is configured
 * (no empty/zero prices and no yearly seat intervals during monthly-only launch).
 */
export function isTeamOfferConfiguredForCheckout(
    offer: Readonly<{ seatPrices: readonly Readonly<{ interval: "month" | "year"; amountMinor: number }>[] }>,
): boolean {
    const hasPositiveMonthly = offer.seatPrices.some(price => price.interval === "month" && price.amountMinor > 0);
    const hasYearly = offer.seatPrices.some(price => price.interval === "year");
    return hasPositiveMonthly && !hasYearly;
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
