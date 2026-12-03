import { computeSha256HexDigest } from '../crypto/canonicalDigest.js';

/** The incumbent relationship identity, shared by its issuer and both endpoints. */
export function deriveWorkspaceSyncRelationshipId(operationId: string): string {
  return `relationship_${computeSha256HexDigest(operationId)}`;
}
