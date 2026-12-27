import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import type { ApiSessionClient } from '@/api/session/sessionClient';
import {
  normalizePermissionModeQueuedPromptLocalIds,
  normalizePermissionModeQueuedPromptUserMessageSeqs,
  readHighestPermissionModeQueuedPromptUserMessageSeq,
  type PermissionModeQueuedPrompt,
} from './queuedPrompt';

type LocalSpecialCommandSession = Partial<Pick<ApiSessionClient,
  'confirmUserMessageLocallyConsumed' | 'observeProviderInputSettlement'>>;

type QueuedPromptDeliveryIdentity = Readonly<{
  localIds: readonly string[];
  userMessageSeq: number | null;
  userMessageSeqs: readonly number[];
}>;

export function readQueuedPromptDeliveryIdentity(message: PermissionModeQueuedPrompt): QueuedPromptDeliveryIdentity {
  return {
    localIds: normalizePermissionModeQueuedPromptLocalIds(message),
    userMessageSeq: readHighestPermissionModeQueuedPromptUserMessageSeq(message),
    userMessageSeqs: normalizePermissionModeQueuedPromptUserMessageSeqs(message),
  };
}

export function hasQueuedPromptDeliveryIdentity(identity: QueuedPromptDeliveryIdentity): boolean {
  return identity.localIds.length > 0 || identity.userMessageSeq !== null || identity.userMessageSeqs.length > 0;
}

export function confirmLocallyConsumedPrompt(session: LocalSpecialCommandSession, message: PermissionModeQueuedPrompt): void {
  if (message.hostContextOnly) return;
  const identity = readQueuedPromptDeliveryIdentity(message);
  if (!hasQueuedPromptDeliveryIdentity(identity)) return;
  session.confirmUserMessageLocallyConsumed?.(identity);
}

/** The host answered the command itself, also when it refused it: nothing waits behind it. */
export function observeLocalSpecialCommandSettlement(params: Readonly<{
  session: LocalSpecialCommandSession;
  message: PermissionModeQueuedPrompt;
  localCommandFailure?: SessionRuntimeIssueV1;
}>): void {
  if (params.message.hostContextOnly) return;
  const identity = readQueuedPromptDeliveryIdentity(params.message);
  if (identity.localIds.length !== 1) return;
  const localId = identity.localIds[0]!;
  params.session.observeProviderInputSettlement?.({
    kind: 'accepted',
    localId,
    userMessageSeq: identity.userMessageSeq,
    ...(params.localCommandFailure ? { localCommandFailure: params.localCommandFailure } : {}),
    ...(identity.userMessageSeqs.length > 0 ? { userMessageSeqs: identity.userMessageSeqs } : {}),
  });
}
