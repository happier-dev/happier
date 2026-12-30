import { computeCanonicalDomainSeparatedHexDigest } from '../crypto/canonicalDigest.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { deriveArmedActionKeyV1 } from '../crypto/keyDerivation.js';
import type { RestrictedArmingDelegationScopeV1 } from '../deployments/machineSecretGrantV1.js';

/** One save of one trigger. Every save and every renewal has its own `armingGrantId`. */
type ArmedActionScope = Pick<RestrictedArmingDelegationScopeV1, 'homeId' | 'accountId' | 'automationId' | 'armingGrantId'>;

function commitArmedAction(scope: ArmedActionScope, actionId: string, key: Uint8Array): string {
  return computeCanonicalDomainSeparatedHexDigest('happier:armed-action:v1',
    [scope.homeId, scope.accountId, scope.automationId, scope.armingGrantId, actionId, key]);
}

/**
 * One exact private Action operand. The Home keeps only this digest in the existing signed commitment list, so it
 * cannot substitute a folder, a copy policy, or another input after the person saved the arm.
 */
export function commitArmedActionOperandV1(scope: ArmedActionScope, actionId: string, key: Uint8Array, operand: unknown): string {
  return computeCanonicalDomainSeparatedHexDigest('happier:armed-action-operand:v1',
    [scope.homeId, scope.accountId, scope.automationId, scope.armingGrantId, actionId, key,
      createCanonicalJsonSigningInput(operand)]);
}

export type ArmedActionOperandCommitmentV1 = 'verified' | 'missing' | 'invalid';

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

/** `missing` is an arm made before this exact-operand commitment existed; an extant, nonmatching list is invalid. */
export function isArmedActionOperandCommittedV1(
  delegation: ArmedActionScope & Pick<RestrictedArmingDelegationScopeV1, 'actionCommitments'>,
  actionId: string,
  key: Uint8Array,
  operand: unknown,
): ArmedActionOperandCommitmentV1 {
  if (delegation.actionCommitments === undefined) return 'missing';
  return delegation.actionCommitments.includes(commitArmedActionOperandV1(delegation, actionId, key, operand))
    ? 'verified' : 'invalid';
}
