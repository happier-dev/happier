import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/protocol/crypto/canonicalDigest';

export function deriveBrokerRentalEventId(endpointId: string, eventId: string): string {
    return computeCanonicalDomainSeparatedDigest('happier:broker:signed-event-id:v1', [endpointId, eventId]);
}
