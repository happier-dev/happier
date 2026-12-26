import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import { deriveNewAgentRequests } from '@/sync/domains/permissions/deriveNewAgentRequests';
import type { Session } from '@/sync/domains/state/storageTypes';
import { isTimestampAfterVoiceSessionAttemptStart } from '@/voice/session/voiceSessionStore';
import { getVoiceAgentRequestHook } from './voiceHooksRegistry';

type SessionLike = Pick<Session, 'id' | 'agentState' | 'serverId'> | null | undefined;

export function reportNewAgentRequestsFromSessionTransition(
  previousSession: SessionLike,
  nextSession: SessionLike,
): void {
  const onAgentRequest = getVoiceAgentRequestHook();
  if (!onAgentRequest) return;
  const sessionId = String(nextSession?.id ?? '').trim();
  const address = normalizeSessionAddress(nextSession?.serverId, sessionId);
  if (!address) return;

  const requests = nextSession?.agentState?.requests;
  for (const nextRequest of deriveNewAgentRequests(previousSession?.agentState?.requests, requests)) {
    if (!previousSession && !isTimestampAfterVoiceSessionAttemptStart(requests?.[nextRequest.requestId]?.createdAt)) continue;
    onAgentRequest(
      address,
      nextRequest.requestId,
      nextRequest.requestKind,
      nextRequest.toolName,
      nextRequest.toolArgs,
    );
  }
}
