import { isPermissionModeGrantedV1, type CallerInputConstraintsV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { resolveEffectivePermissionMode } from '@happier-dev/protocol/actions/permissionPrivilege';
import type { SessionInputCausalPermissionAuthorityV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { PermissionMode } from '@/api/permissionModes';

export { parsePermissionIntentAlias as normalizePermissionModeToIntent } from '@happier-dev/agents';

type SessionPermissionModeAdmission =
  | Readonly<{ ok: true; mode: PermissionMode }>
  | Readonly<{ ok: false; reason: 'permission_mode_not_granted' }>;

/** Admit a normalized mode before saving a Session baseline or delivering a turn. */
export function admitSessionPermissionMode(params: Readonly<{
  mode: PermissionMode;
  callerInputConstraints?: CallerInputConstraintsV1;
  causalPermissionAuthority?: SessionInputCausalPermissionAuthorityV1;
}>): SessionPermissionModeAdmission {
  if (params.callerInputConstraints && !isPermissionModeGrantedV1(params.callerInputConstraints, params.mode)) {
    return { ok: false, reason: 'permission_mode_not_granted' };
  }
  const authority = params.causalPermissionAuthority;
  if (!authority) return { ok: true, mode: params.mode };
  const effective = resolveEffectivePermissionMode({
    currentMode: params.mode,
    admittedPermissionCeiling: authority.admittedPermissionCeiling,
  });
  return effective.ok
    ? { ok: true, mode: effective.effectiveMode }
    : { ok: false, reason: 'permission_mode_not_granted' };
}
