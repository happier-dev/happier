import type { ActionId } from './actionIds.js';
import type { QualifiedPluginActionId } from '../plugins/actions/qualifiedActionId.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { computeCanonicalDomainSeparatedDigest } from '../crypto/canonicalDigest.js';
import { projectNativeJsonValueForTransport } from '../json/strictJsonValue.js';
import type { TEAM_CREDENTIAL_BROKER_SHARE_VALUE_ACTION_ID_V1 } from '../teams/credentials/actionIdsV1.js';
import type { ActionResolvedSessionTargetsV1 } from './sessionTargetV1.js';

/** Exact admitted operands, including their domain revision, bound by the approval owner. */
export function computeActionInputApprovalDigestV1(
  actionId: ActionId | QualifiedPluginActionId | typeof TEAM_CREDENTIAL_BROKER_SHARE_VALUE_ACTION_ID_V1, input: unknown,
  sessionTargetsV1?: ActionResolvedSessionTargetsV1): string {
  // Native schema outputs may retain optional undefined members that transport omits.
  const parts = [actionId, createCanonicalJsonSigningInput(projectNativeJsonValueForTransport(input))];
  // A many-capable operand retains its selector; its already-resolved target
  // snapshot is part of this operation, not another selection or authority.
  if (sessionTargetsV1) parts.push(createCanonicalJsonSigningInput(projectNativeJsonValueForTransport(sessionTargetsV1)));
  return computeCanonicalDomainSeparatedDigest('action.present-user-approval.v1', parts);
}
