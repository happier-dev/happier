import { describe, expect, it } from 'vitest';

import { createRemoteAssistantConsentProofV1, verifyRemoteAssistantConsentProofV1 } from './remoteAssistantConsentProof';

const subject = {
  accountContentRoot: new Uint8Array(32).fill(7),
  serverIdentityId: 'srv_home',
  accountId: 'account-a',
  tokenId: '00000000-0000-4000-8000-000000000001',
};

describe('remote assistant consent proof', () => {
  it('verifies only for the same key, Home, Account and connection', () => {
    const proof = createRemoteAssistantConsentProofV1(subject);
    expect(verifyRemoteAssistantConsentProofV1({ ...subject, proof })).toBe(true);
    for (const changed of [
      { accountContentRoot: new Uint8Array(32).fill(8) },
      { serverIdentityId: 'srv_other' },
      { accountId: 'account-b' },
      { tokenId: '00000000-0000-4000-8000-000000000002' },
    ]) {
      expect(verifyRemoteAssistantConsentProofV1({ ...subject, ...changed, proof })).toBe(false);
    }
  });

  it('refuses a missing, malformed or truncated proof', () => {
    const proof = createRemoteAssistantConsentProofV1(subject);
    for (const presented of [undefined, '', 'not base64url!', proof.slice(0, 20)]) {
      expect(verifyRemoteAssistantConsentProofV1({ ...subject, proof: presented })).toBe(false);
    }
  });
});
