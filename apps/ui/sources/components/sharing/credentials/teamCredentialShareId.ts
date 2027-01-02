import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import type { TeamCredentialSourceBindingV1 } from '@happier-dev/protocol/teams/credentials/sourceBindingV1';

/**
 * Apps keep naming the share they were set up with. The same person lending the same connection
 * to the same Team again gets the same id, so those apps work again without being set up anew.
 */
export function teamCredentialShareId(input: Readonly<{
    teamId: string;
    accountId: string;
    source: TeamCredentialSourceBindingV1;
}>): string {
    return bytesToHex(sha256(utf8ToBytes(createCanonicalJsonSigningInput(['team-credential-share', input.teamId, input.accountId, input.source]))));
}
