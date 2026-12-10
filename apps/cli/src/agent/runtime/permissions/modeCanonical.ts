import { isPermissionModeGrantedV1, type CallerInputConstraintsV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { resolveEffectivePermissionMode } from '@happier-dev/protocol/actions/permissionPrivilege';
import { evaluateOrganizationPolicyPermissionCeiling, getOrganizationPolicyLimits, type OrganizationPolicyLoadResult } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { AGENT_PERMISSION_INTENTS_V1, type AgentPermissionIntentV1 } from '@happier-dev/protocol/runtime/permissionIntentV1';
import type { SessionInputCausalPermissionAuthorityV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { PermissionMode } from '@/api/permissionModes';
import { configuration } from '@/configuration';

export { parsePermissionIntentAlias as normalizePermissionModeToIntent } from '@happier-dev/agents/permissions';

export type SessionPermissionModeRefusal =
  | Readonly<{ ok: false; reason: 'permission_mode_not_granted' }>
  | Readonly<{ ok: false; reason: 'permission_exceeds_ceiling' | 'policy_denied_field'; field: string }>;

/** Project the same admission decision for providers with native launch-time mode locks. */
export function readMachineAllowedPermissionIntents(
  organizationPolicy: OrganizationPolicyLoadResult,
): readonly AgentPermissionIntentV1[] | undefined {
  if (getOrganizationPolicyLimits(organizationPolicy)?.permissionCeiling === undefined) return undefined;
  const allowed = AGENT_PERMISSION_INTENTS_V1.filter(mode => admitSessionPermissionMode({ mode, organizationPolicy }).ok);
  return allowed.length === AGENT_PERMISSION_INTENTS_V1.length ? undefined : Object.freeze(allowed);
}

/** Admit a normalized mode before saving a Session baseline or delivering a turn. */
export function admitSessionPermissionMode(params: Readonly<{
  mode: PermissionMode;
  callerInputConstraints?: CallerInputConstraintsV1;
  causalPermissionAuthority?: SessionInputCausalPermissionAuthorityV1;
  organizationPolicy?: OrganizationPolicyLoadResult;
}>): Readonly<{ ok: true; mode: PermissionMode }> | SessionPermissionModeRefusal {
  if (params.callerInputConstraints && !isPermissionModeGrantedV1(params.callerInputConstraints, params.mode)) {
    return { ok: false, reason: 'permission_mode_not_granted' };
  }
  const policy = evaluateOrganizationPolicyPermissionCeiling(params.organizationPolicy ?? configuration.organizationPolicy, params.mode);
  if (!policy.ok) return { ok: false, reason: policy.code, field: policy.path };

  let mode = params.mode;
  const authority = params.causalPermissionAuthority;
  if (authority) {
    const effective = resolveEffectivePermissionMode({
      currentMode: mode,
      admittedPermissionCeiling: authority.admittedPermissionCeiling,
    });
    if (!effective.ok) return { ok: false, reason: 'permission_mode_not_granted' };
    mode = effective.effectiveMode;
  }

  return { ok: true, mode };
}
