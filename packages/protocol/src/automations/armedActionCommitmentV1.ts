import { computeCanonicalDomainSeparatedHexDigest } from '../crypto/canonicalDigest.js';
import { deriveArmedActionKeyV1 } from '../crypto/keyDerivation.js';
import type { RestrictedArmingDelegationScopeV1 } from '../deployments/machineSecretGrantV1.js';

/** One save of one trigger. Every save and every renewal has its own `armingGrantId`. */
type ArmedActionScope = Pick<RestrictedArmingDelegationScopeV1, 'homeId' | 'accountId' | 'automationId' | 'armingGrantId'>;

function commitArmedAction(scope: ArmedActionScope, actionId: string, key: Uint8Array): string {
  return computeCanonicalDomainSeparatedHexDigest('happier:armed-action:v1',
    [scope.homeId, scope.accountId, scope.automationId, scope.armingGrantId, actionId, key]);
}

/** What the person signs about the Actions of a saved start. The Home reads how many there are, not which. */
export function commitArmedActionsV1(scope: ArmedActionScope, actionIds: readonly string[], armKeySeed: Uint8Array): string[] {
  return [...new Set(actionIds)].map(actionId => {
    const key = deriveArmedActionKeyV1(armKeySeed, actionId);
    try { return commitArmedAction(scope, actionId, key); } finally { key.fill(0); }
  }).sort();
}

/** Whether the person's saved start holds this Action, as the key the computer shows proves. */
export function isArmedActionV1(delegation: ArmedActionScope & Pick<RestrictedArmingDelegationScopeV1, 'actionCommitments'>,
  actionId: string, key: Uint8Array): boolean {
  return delegation.actionCommitments?.includes(commitArmedAction(delegation, actionId, key)) === true;
}
