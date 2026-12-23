import { parsePermissionIntentAlias as normalizePermissionModeToIntent } from '@happier-dev/agents/permissions';
import { resolveEffectivePermissionMode } from '@happier-dev/protocol/actions/permissionPrivilege';
import { isPermissionModeGrantedV1, type CallerInputConstraintsV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { evaluateOrganizationPolicyPermissionCeiling, type OrganizationPolicyLoadResult } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import type { SessionInputCausalPermissionAuthorityV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { SESSION_PERMISSION_MODES } from '@happier-dev/protocol/sessions/metadata/permission-modes';

type PermissionMode = (typeof SESSION_PERMISSION_MODES)[number];

export type SessionPermissionModeRefusal =
  | Readonly<{ ok: false; reason: 'permission_mode_not_granted' }>
  | Readonly<{ ok: false; reason: 'permission_exceeds_ceiling' | 'policy_denied_field'; field: string }>;

/** Admit a normalized mode before saving a Session baseline or delivering a turn. */
export function admitSessionPermissionMode(params: Readonly<{
  mode: PermissionMode;
  callerInputConstraints?: CallerInputConstraintsV1;
  causalPermissionAuthority?: SessionInputCausalPermissionAuthorityV1;
  organizationPolicy: OrganizationPolicyLoadResult;
}>): Readonly<{ ok: true; mode: PermissionMode }> | SessionPermissionModeRefusal {
  if (params.callerInputConstraints && !isPermissionModeGrantedV1(params.callerInputConstraints, params.mode)) {
    return { ok: false, reason: 'permission_mode_not_granted' };
  }
  const policy = evaluateOrganizationPolicyPermissionCeiling(params.organizationPolicy, params.mode);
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

export function resolvePermissionModeForQueueingUserMessage(opts: {
  currentPermissionMode: PermissionMode | undefined;
  messagePermissionModeRaw: unknown;
  callerInputConstraints?: CallerInputConstraintsV1;
  causalPermissionAuthority?: SessionInputCausalPermissionAuthorityV1;
  organizationPolicy: OrganizationPolicyLoadResult;
}): { ok: true; currentPermissionMode: PermissionMode | undefined; queuePermissionMode: PermissionMode; didChange: boolean }
  | SessionPermissionModeRefusal {
  const baseline = normalizePermissionModeToIntent(opts.currentPermissionMode) ?? opts.currentPermissionMode;
  // Send carries turn intent. Only the immediate mode Action changes the
  // Session baseline; steering still compares canonical effective modes.
  const requestedMode = normalizePermissionModeToIntent(opts.messagePermissionModeRaw) ?? baseline ?? 'default';
  // Resolve once at queue admission, before choosing new-turn or steer delivery.
  // Runtime configuration and replacement consume this admitted effective mode.
  const admitted = admitSessionPermissionMode({
    mode: requestedMode,
    callerInputConstraints: opts.callerInputConstraints,
    causalPermissionAuthority: opts.causalPermissionAuthority,
    organizationPolicy: opts.organizationPolicy,
  });
  if (!admitted.ok) return admitted;
  const queuePermissionMode = admitted.mode;
  return {
    ok: true,
    currentPermissionMode: baseline,
    queuePermissionMode,
    didChange: queuePermissionMode !== (baseline ?? 'default'),
  };
}
