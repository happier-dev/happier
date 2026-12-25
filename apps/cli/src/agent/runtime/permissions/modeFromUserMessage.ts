import { resolvePermissionModeForQueueingUserMessage as resolvePortablePermissionModeForQueueingUserMessage } from '@happier-dev/agent-session-host/sessionInputPermission';
import type { OrganizationPolicyLoadResult } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { resolvePermissionPrivilegeOrdinal } from '@happier-dev/protocol/actions/permissionPrivilege';
import { isPermissionModeGrantedV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { readSessionInputAuthority, type SessionInputAdmissionReceiptV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { resolveSenderPermissionMode } from '@happier-dev/agent-session-host/sessionInputPermission';
import type { PermissionMode, UserMessage } from '@/api/types';
import { configuration } from '@/configuration';
import { normalizePermissionModeToIntent } from './modeCanonical';

/**
 * A person sent a refused message again: it goes in the Session's current mode, not the one it was refused in.
 * It stays its writer's message, so it gets no more than the writer may use. Undefined: it keeps its own mode.
 */
export function readModeForRefusedInputSentAgain(message: UserMessage, receipt: SessionInputAdmissionReceiptV1 | undefined, sessionMode: PermissionMode | undefined) {
  const current = sessionMode && normalizePermissionModeToIntent(sessionMode);
  if (message.sentAgainAfterRefusal !== true || !current || !receipt) return undefined;
  // The app sends through a computer when it can; Home then names the person it verified behind that.
  if (receipt.issuer === 'authenticatedMachine' && !receipt.verifiedPresentUser) return undefined;
  const authority = readSessionInputAuthority(message.meta, 'stored');
  // Input an Agent, a Workflow or a plugin wrote keeps the ceiling it was admitted with.
  if (!authority || !['happierApp', 'voiceInput', 'cli'].includes(authority.producer) || authority.permission.requestedPermissionCeiling) return undefined;
  // Such a guest's own limit isn't on the message, so the mode may only go down.
  if (receipt.sessionRelationship === 'nonOwner' && resolvePermissionPrivilegeOrdinal(current)!
    > resolvePermissionPrivilegeOrdinal(authority.permission.admittedPermissionCeiling)!) return undefined;
  const mode = resolveSenderPermissionMode(current, receipt);
  return !receipt.callerInputConstraints || isPermissionModeGrantedV1(receipt.callerInputConstraints, mode) ? mode : undefined;
}

export function resolvePermissionModeForQueueingUserMessage(params: Omit<Parameters<typeof resolvePortablePermissionModeForQueueingUserMessage>[0], 'organizationPolicy'>
  & Readonly<{ organizationPolicy?: OrganizationPolicyLoadResult }>,
): ReturnType<typeof resolvePortablePermissionModeForQueueingUserMessage> {
  return resolvePortablePermissionModeForQueueingUserMessage({
    ...params, organizationPolicy: params.organizationPolicy ?? configuration.organizationPolicy,
  });
}
