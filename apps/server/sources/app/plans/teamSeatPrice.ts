import type { PlanIntervalV1 } from '@happier-dev/protocol/plans/accountPlanV1';

/** Hosted servicing can use a mapped product even after its sale price is withdrawn. */
export function qualifyHostedTeamProduct<Offer extends Readonly<{ polarProductId?: string }>>(offer: Offer | null | undefined) {
    return offer?.polarProductId ? { ...offer, polarProductId: offer.polarProductId } : null;
}

/** A new Team purchase uses a positive monthly price in a monthly-only offer. */
export function selectTeamSeatPrice<Price extends Readonly<{ interval: PlanIntervalV1; amountMinor: number }>>(
    offer: Readonly<{ seatPrices: readonly Price[] }> | null | undefined,
): Price | null {
    if (!offer || offer.seatPrices.some(price => price.interval === 'year')) return null;
    return offer.seatPrices.find(price => price.interval === 'month' && price.amountMinor > 0) ?? null;
}

/** The live sale requires a mapped product and a Home that can verify checkout. */
export function selectHostedTeamSeatPrice<Price extends Readonly<{ interval: PlanIntervalV1; amountMinor: number }>>(
    offer: Readonly<{ polarProductId?: string; seatPrices: readonly Price[] }> | null | undefined,
    canVerifyCheckout: boolean,
): Price | null {
    return canVerifyCheckout ? selectTeamSeatPrice(qualifyHostedTeamProduct(offer)) : null;
}
