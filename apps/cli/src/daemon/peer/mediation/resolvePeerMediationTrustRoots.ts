import { readRestrictedMachineCredentialScope } from '@/auth/restrictedMachineCredentialScope';
import { readServerIdentityIdFromFeaturesSnapshot, type CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';

import type { DirectRouteGrantTrustRoot } from './verifyDirectRouteGrant';

/** A restricted computer can only read the public projection, so it takes the keys of the Home its own sign-in is bound to. */
function isBoundRestrictedHome(snapshot: CliServerFeaturesSnapshot, machineToken: string | undefined): boolean {
  const homeId = machineToken ? readRestrictedMachineCredentialScope(machineToken)?.homeId : undefined;
  return homeId !== undefined && homeId === readServerIdentityIdFromFeaturesSnapshot(snapshot);
}

export function resolvePeerMediationTrustRoots(
  snapshot: CliServerFeaturesSnapshot | undefined,
  nowMs: number,
  machineToken?: string,
): readonly DirectRouteGrantTrustRoot[] {
  return snapshot?.status === 'ready' && (snapshot.provenance === 'authenticated' || isBoundRestrictedHome(snapshot, machineToken))
    ? snapshot.features.capabilities.machines.peerMediation.grantSigningKeys
        .filter((key) => key.expiresAt == null || key.expiresAt > nowMs)
        .map((key) => ({ keyId: key.keyId, publicKey: key.publicKey, expiresAt: key.expiresAt }))
    : [];
}
