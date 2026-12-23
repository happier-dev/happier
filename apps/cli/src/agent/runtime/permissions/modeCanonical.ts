import {
  admitSessionPermissionMode as admitPortableSessionPermissionMode,
  type SessionPermissionModeRefusal,
} from '@happier-dev/agent-session-host/sessionInputPermission';
import { getOrganizationPolicyLimits, type OrganizationPolicyLoadResult } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { AGENT_PERMISSION_INTENTS_V1, type AgentPermissionIntentV1 } from '@happier-dev/protocol/runtime/permissionIntentV1';
import { configuration } from '@/configuration';

export { parsePermissionIntentAlias as normalizePermissionModeToIntent } from '@happier-dev/agents/permissions';
export type { SessionPermissionModeRefusal };

/** Project the same admission decision for providers with native launch-time mode locks. */
export function readMachineAllowedPermissionIntents(
  organizationPolicy: OrganizationPolicyLoadResult,
): readonly AgentPermissionIntentV1[] | undefined {
  if (getOrganizationPolicyLimits(organizationPolicy)?.permissionCeiling === undefined) return undefined;
  const allowed = AGENT_PERMISSION_INTENTS_V1.filter(mode => admitSessionPermissionMode({ mode, organizationPolicy }).ok);
  return allowed.length === AGENT_PERMISSION_INTENTS_V1.length ? undefined : Object.freeze(allowed);
}

export function admitSessionPermissionMode(params: Omit<Parameters<typeof admitPortableSessionPermissionMode>[0], 'organizationPolicy'>
  & Readonly<{ organizationPolicy?: OrganizationPolicyLoadResult }>,
): ReturnType<typeof admitPortableSessionPermissionMode> {
  return admitPortableSessionPermissionMode({ ...params, organizationPolicy: params.organizationPolicy ?? configuration.organizationPolicy });
}
