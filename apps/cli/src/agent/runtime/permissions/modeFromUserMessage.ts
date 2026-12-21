import { resolvePermissionModeForQueueingUserMessage as resolvePortablePermissionModeForQueueingUserMessage } from '@happier-dev/agent-session-host/sessionInputPermission';
import type { OrganizationPolicyLoadResult } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { configuration } from '@/configuration';

export function resolvePermissionModeForQueueingUserMessage(params: Omit<Parameters<typeof resolvePortablePermissionModeForQueueingUserMessage>[0], 'organizationPolicy'>
  & Readonly<{ organizationPolicy?: OrganizationPolicyLoadResult }>,
): ReturnType<typeof resolvePortablePermissionModeForQueueingUserMessage> {
  return resolvePortablePermissionModeForQueueingUserMessage({
    ...params, organizationPolicy: params.organizationPolicy ?? configuration.organizationPolicy,
  });
}
