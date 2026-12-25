import { resolvePermissionModeForQueueingUserMessage as resolvePortablePermissionModeForQueueingUserMessage } from '@happier-dev/agent-session-host/sessionInputPermission';
import type { PermissionIntent } from '@happier-dev/agents';
import type { OrganizationPolicyLoadResult } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { resolvePermissionPrivilegeOrdinal } from '@happier-dev/protocol/actions/permissionPrivilege';
import { isPermissionModeGrantedV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { readSessionInputAuthority, type SessionInputAdmissionReceiptV1, type SessionInputRequest } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { resolveSenderPermissionMode } from '@happier-dev/agent-session-host/sessionInputPermission';
import type { PermissionMode, UserMessage } from '@/api/types';
import { configuration } from '@/configuration';
import { normalizePermissionModeToIntent } from './modeCanonical';

type AdmittedInput = NonNullable<ReturnType<typeof readSessionInputAuthority>> | SessionInputRequest;

/** Whether a person typed this message. The computer that passes it on can't say so by itself: Home names the person it verified. */
export function isTypedByPerson(input: AdmittedInput, receipt: SessionInputAdmissionReceiptV1): boolean {
  if (receipt.issuer === 'authenticatedMachine' && !receipt.verifiedPresentUser) return false;
  // Input an Agent, a Workflow or a plugin wrote keeps the ceiling it was admitted with.
  return ['happierApp', 'voiceInput', 'cli'].includes(input.producer) && !input.permission.requestedPermissionCeiling;
}

/**
 * The person of a Session changed its mode, and this computer can't read it in their record: their own message names it.
 * It lifts a stricter mode the Session started in, to 'default' and no higher. In a Session that started again after a
 * stop, and where they said nothing since, a message the Home verified as theirs lifts it to the mode it names.
 */
export function readModeLiftedByOwnMessage(input: AdmittedInput, receipt: SessionInputAdmissionReceiptV1, messageMode: unknown, known: PermissionMode, startedAgain: boolean): PermissionIntent | undefined {
  if (receipt.sessionRelationship !== 'owner' || !isTypedByPerson(input, receipt)) return undefined;
  const chosen = typeof messageMode === 'string' ? normalizePermissionModeToIntent(messageMode) : undefined;
  const standard = resolvePermissionPrivilegeOrdinal('default')!;
  if (chosen && startedAgain && receipt.verifiedPresentUser && resolvePermissionPrivilegeOrdinal(chosen)! > resolvePermissionPrivilegeOrdinal(known)!) return chosen;
  return chosen && resolvePermissionPrivilegeOrdinal(known)! < standard && resolvePermissionPrivilegeOrdinal(chosen)! >= standard ? 'default' : undefined;
}

/**
 * A person sent a refused message again: it goes in the Session's current mode, not the one it was refused in.
 * It stays its writer's message, so it gets no more than the writer may use. Undefined: it keeps its own mode.
 */
export function readModeForRefusedInputSentAgain(message: UserMessage, receipt: SessionInputAdmissionReceiptV1 | undefined, sessionMode: PermissionMode | undefined) {
  const current = sessionMode && normalizePermissionModeToIntent(sessionMode);
  if (message.sentAgainAfterRefusal !== true || !current || !receipt) return undefined;
  const authority = readSessionInputAuthority(message.meta, 'stored');
  if (!authority || !isTypedByPerson(authority, receipt)) return undefined;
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
