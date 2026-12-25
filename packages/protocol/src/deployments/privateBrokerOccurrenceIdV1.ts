import { computeSha256HexDigest } from '../crypto/canonicalDigest.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';

/** Names one thing of one due time. `sourceId` is the schedule the time belongs to. Everybody who needs the name derives it. */
export function derivePrivateBrokerOccurrenceIdV1(
  domain: string, homeId: string, accountId: string, sourceId: string, scheduledFor: number,
): string {
  const digest = computeSha256HexDigest(createCanonicalJsonSigningInput([domain, homeId, accountId, sourceId, scheduledFor]));
  return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-8${digest.slice(13, 16)}-8${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
}
