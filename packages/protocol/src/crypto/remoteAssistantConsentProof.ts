import { decodeBase64, encodeBase64 } from './base64.js';
import { deriveKey, deriveRemoteAssistantConsentKeyV1 } from './keyDerivation.js';

/**
 * The person's proof that they allowed one remote assistant connection their encrypted content.
 * Only a holder of the Account content root can write it, so a Home that stores and forwards it
 * cannot grant the consent itself. The daemon recomputes it with its own copy of the root.
 * A content-root rotation retires every proof; the person allows the connection again.
 */
export const REMOTE_ASSISTANT_CONSENT_PROOF_USAGE_V1 = 'Happier remote assistant content consent';

type ConsentProofSubject = Readonly<{
  accountContentRoot: Uint8Array;
  serverIdentityId: string;
  accountId: string;
  /** The connection's API token id. */
  tokenId: string;
}>;

function deriveProof({ accountContentRoot, serverIdentityId, accountId, tokenId }: ConsentProofSubject): Uint8Array {
  const key = deriveRemoteAssistantConsentKeyV1(accountContentRoot);
  try {
    return deriveKey(key, REMOTE_ASSISTANT_CONSENT_PROOF_USAGE_V1, ['v1', serverIdentityId, accountId, tokenId, 'via_home']);
  } finally {
    key.fill(0);
  }
}

export function createRemoteAssistantConsentProofV1(subject: ConsentProofSubject): string {
  const proof = deriveProof(subject);
  try {
    return encodeBase64(proof, 'base64url');
  } finally {
    proof.fill(0);
  }
}

export function verifyRemoteAssistantConsentProofV1(subject: ConsentProofSubject & Readonly<{ proof: string | undefined }>): boolean {
  if (!subject.proof) return false;
  let presented: Uint8Array;
  try {
    presented = decodeBase64(subject.proof, 'base64url');
  } catch {
    return false;
  }
  const expected = deriveProof(subject);
  try {
    if (presented.length !== expected.length) return false;
    let difference = 0;
    for (let index = 0; index < expected.length; index += 1) difference |= presented[index]! ^ expected[index]!;
    return difference === 0;
  } finally {
    expected.fill(0);
  }
}
