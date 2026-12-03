import { isPermissionModeGrantedV1, type CallerInputConstraintsV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { resolveEffectivePermissionMode } from '@happier-dev/protocol/actions/permissionPrivilege';
import { evaluateOrganizationPolicyPermissionCeiling, type OrganizationPolicyLoadResult } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import type { SessionInputCausalPermissionAuthorityV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { PermissionMode } from '@/api/permissionModes';
import { configuration } from '@/configuration';

export { parsePermissionIntentAlias as normalizePermissionModeToIntent } from '@happier-dev/agents';

export type SessionPermissionModeRefusal =
  | Readonly<{ ok: false; reason: 'permission_mode_not_granted' }>
  | Readonly<{ ok: false; reason: 'permission_exceeds_ceiling' | 'policy_denied_field'; field: string }>;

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
