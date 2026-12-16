import { canTargetConnectedServiceQuotaResetV1 } from '@happier-dev/protocol/connect/configurationActionsV1';
import {
    isConnectedServiceQuotaRecoveryCreditAvailable,
    type ConnectedServiceQuotaRecoveryCreditV1,
    type ConnectedServiceQuotaRecoveryCreditsV1,
} from '@happier-dev/protocol/connect/connected-service-schemas';

export function readQuotaRecoveryCreditId(credit: ConnectedServiceQuotaRecoveryCreditV1): string | null {
    return credit.id?.trim() || null;
}

/** The provider count is authoritative even when detailed grants are capped or undisclosed. */
export function readQuotaResetOffers(inventory: ConnectedServiceQuotaRecoveryCreditsV1, now: number) {
    const { availableCount } = inventory;
    const eligible = inventory.credits.filter(credit => isConnectedServiceQuotaRecoveryCreditAvailable(credit, now));
    const identified = eligible.flatMap(credit => {
        const id = readQuotaRecoveryCreditId(credit);
        return id ? [{ credit, id }] : [];
    }).slice(0, availableCount);
    return { availableCount, identified, eligible, aggregateCount: availableCount - identified.length };
}

export type SessionQuotaResetOffer = Readonly<{
    machineId: string;
    sessionId: string;
    providerCreditId?: string;
}>;

/** Present the available reset for the qualified Session control target. */
export function readSessionQuotaResetOffer(
    inventory: ConnectedServiceQuotaRecoveryCreditsV1,
    now: number,
    target: Readonly<{ machineId: string; sessionId: string; isShared?: boolean }>,
): SessionQuotaResetOffer | null {
    const { availableCount, identified } = readQuotaResetOffers(inventory, now);
    const providerCreditId = identified[0]?.id;
    if (availableCount === 0 || !canTargetConnectedServiceQuotaResetV1({
        isCustodian: target.isShared === false, sessionId: target.sessionId, providerCreditId,
    })) return null;
    return {
        machineId: target.machineId,
        sessionId: target.sessionId,
        ...(providerCreditId === undefined ? {} : { providerCreditId }),
    };
}

/** Unknown details and unenumerated offers leave acceptance to the effect-time owner. */
export function quotaResetOfferIsDefinitivelyAbsent(
    inventory: ConnectedServiceQuotaRecoveryCreditsV1,
    now: number,
    providerCreditId?: string,
): boolean {
    const offers = readQuotaResetOffers(inventory, now);
    if (providerCreditId === undefined ? offers.availableCount > 0
        : offers.aggregateCount > 0 || offers.identified.some(offer => offer.id === providerCreditId)) return false;
    return !inventory.credits.some(credit => credit.status === 'unknown'
        && (credit.expiresAtMs == null || credit.expiresAtMs > now)
        && (providerCreditId === undefined || readQuotaRecoveryCreditId(credit) === providerCreditId));
}
