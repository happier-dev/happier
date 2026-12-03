import type { CallerInputConstraintsV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import type { OrganizationPolicyLoadResult } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import type { SessionInputCausalPermissionAuthorityV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { PermissionMode } from '@/api/types';

import { admitSessionPermissionMode, normalizePermissionModeToIntent, type SessionPermissionModeRefusal } from './modeCanonical';

export function resolvePermissionModeForQueueingUserMessage(opts: {
  currentPermissionMode: PermissionMode | undefined;
  messagePermissionModeRaw: unknown;
  callerInputConstraints?: CallerInputConstraintsV1;
  causalPermissionAuthority?: SessionInputCausalPermissionAuthorityV1;
  organizationPolicy?: OrganizationPolicyLoadResult;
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
