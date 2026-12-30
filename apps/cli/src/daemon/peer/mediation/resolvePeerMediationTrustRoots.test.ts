import { describe, expect, it } from 'vitest';
import { FeaturesResponseSchema } from '@happier-dev/protocol';

import type { CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { resolvePeerMediationTrustRoots } from './resolvePeerMediationTrustRoots';

const HOME_ID = `srv_${'e'.repeat(32)}`;
const FEATURES = FeaturesResponseSchema.parse({
  features: {},
  capabilities: {
    serverIdentity: { serverIdentityId: HOME_ID },
    machines: {
      peerMediation: {
        grantSigningKeys: [
          { keyId: 'current-key', publicKey: 'cHVibGljLWtleQ', expiresAt: 2_000 },
          { keyId: 'expired-key', publicKey: 'ZXhwaXJlZC1rZXk', expiresAt: 999 },
        ],
      },
    },
  },
});

function ready(
  provenance: 'authenticated' | 'public',
): Extract<CliServerFeaturesSnapshot, { status: 'ready' }> {
  return { status: 'ready', provenance, features: FEATURES };
}

/** The installed sign-in of a computer: restricted to one Home, or the Account's own. */
function machineToken(restrictedHomeId?: string) {
  const claims = restrictedHomeId
    ? { sub: 'account', sid: 'sign-in', provenance: { v: 1, kind: 'restricted_machine', authority: 'account_automation' },
      restrictedMachine: { v: 1, homeId: restrictedHomeId, machineId: 'machine', installationId: 'installation' } }
    : { sub: 'account', sid: 'sign-in', provenance: { v: 1, kind: 'account', authority: 'present_user' } };
  return `header.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.signature`;
}

describe('resolvePeerMediationTrustRoots', () => {
  it('accepts only unexpired roots from the authenticated ready projection', () => {
    expect(resolvePeerMediationTrustRoots(ready('authenticated'), 1_000)).toEqual([
      { keyId: 'current-key', publicKey: 'cHVibGljLWtleQ', expiresAt: 2_000 },
    ]);
  });

  it('rejects roots from a public ready fallback instead of promoting advisory data to authority', () => {
    expect(resolvePeerMediationTrustRoots(ready('public'), 1_000)).toEqual([]);
    expect(resolvePeerMediationTrustRoots(ready('public'), 1_000, machineToken())).toEqual([]);
  });

  it('reads the public projection of the one Home a restricted computer is bound to, and of no other', () => {
    expect(resolvePeerMediationTrustRoots(ready('public'), 1_000, machineToken(HOME_ID))).toEqual([
      { keyId: 'current-key', publicKey: 'cHVibGljLWtleQ', expiresAt: 2_000 },
    ]);
    expect(resolvePeerMediationTrustRoots(ready('public'), 1_000, machineToken(`srv_${'f'.repeat(32)}`))).toEqual([]);
  });
});
