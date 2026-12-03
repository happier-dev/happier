import { readHomeEffectiveEnv } from "@/app/features/catalog/serverFeatureGate";
import { afterTx, type Tx } from "@/storage/inTx";
import { log } from "@/utils/logging/log";

import { createPolarClient, readPolarConfig } from "./polarClient";

export function countActiveTeamSeats(dbReader: Pick<Tx, "teamMembership">, teamId: string): Promise<number> {
    return dbReader.teamMembership.count({ where: { teamId, status: "active" } });
}

/**
 * Canonical Polar Team subscription unit count. A live paid Team always covers at least
 * `freeSeats + 1` units (at least one paid seat above the free tier, or `max(1, activeSeats)`
 * when `freeSeats === 0`), so reconciling a small or shrinking Team never settles at $0 while
 * retaining `paidSeats > 0` Plus limits and pooled storage.
 *
 * Required Polar product setup: unit-based monthly subscription (`metadata.happier_kind = "team"`)
 * with graduated tiers `1..freeSeats = $0` and `freeSeats + 1.. = seatPrice/month` (or flat
 * per-seat monthly pricing when `freeSeats === 0`).
 */
export function resolveTeamSubscriptionUnits(activeSeats: number, freeSeats: number): number {
    return Math.max(freeSeats + 1, activeSeats);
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

// A directory pass may affect many memberships in one transaction. One callback per Team
// reads the final committed count, and a rollback discards the callback with that transaction.
const pendingSeatSync = new WeakMap<Tx, Set<string>>();

export function scheduleTeamSeatSyncInTx(tx: Tx, teamId: string): void {
    if (!readPolarConfig(process.env)) return;
    let teams = pendingSeatSync.get(tx);
    if (!teams) pendingSeatSync.set(tx, teams = new Set());
    if (teams.has(teamId)) return;
    teams.add(teamId);
    afterTx(tx, () => {
        void (async () => {
            const env = await readHomeEffectiveEnv();
            const config = readPolarConfig(env);
            if (!config) return;
            const { reconcileTeamBilling } = await import("./reconcileTeamBilling");
            await reconcileTeamBilling(teamId, { env, polar: createPolarClient(config), membershipChanged: true });
        })().catch((error: unknown) => {
            log({ module: "billing", level: "warn", teamId }, "Polar Team seat sync deferred", error instanceof Error ? error.name : "Error");
        });
    });
}
