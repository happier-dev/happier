import { BrokerHomeComputeTermsV1Schema, type CloudComputerOfferV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import { PRIVATE_PROVISION_BROKER_MAX_LEASE_SECONDS_V1 } from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';

/**
 * The providers a scheduled Run's computer may be rented from, in the order they are tried, and how long it is kept at
 * most: the shortest limit any of them was signed for. Null where an entry's terms are not those of its provider.
 */
export function readBrokerRentalRunTerms(providers: NonNullable<CloudComputerOfferV1['providers']>) {
    const entries = [];
    let durationMs = PRIVATE_PROVISION_BROKER_MAX_LEASE_SECONDS_V1 * 1000;
    for (const { providerId, entryDigest, signedTerms } of providers) {
        if (!signedTerms || !entryDigest) break;
        const terms = BrokerHomeComputeTermsV1Schema.safeParse(signedTerms.entry.settings.rental);
        if (!terms.success || terms.data.provider.id !== providerId) return null;
        const { maxRunMs } = terms.data;
        if (maxRunMs !== undefined) durationMs = Math.min(durationMs, maxRunMs);
        entries.push({ providerId, entryDigest, signedEntry: signedTerms });
    }
    return { entries, durationMs };
}
