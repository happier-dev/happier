import { clearSessionStateFieldFromMetadata } from '@happier-dev/agents/session/state/metadataWriters';
import type { LinkedExternalSessionV1 } from '@happier-dev/protocol';
import { buildLinkedExternalSessionMetadataV1, resolveLinkedExternalSessionAuthorityV1 } from '@happier-dev/protocol/sessions/external/linked-metadata';

import type { StoredCredentials } from '@/persistence';
import { updateSessionMetadataWithRetry } from '@/session/metadata/updateSessionMetadataWithRetry';
import { fetchSessionByIdCompat } from '@/session/transport/http/sessionsHttp';

/**
 * A moved conversation is read, and moved on, from the computer its link names.
 * What the Agent found on the new computer replaces the old one's; details that only
 * the old computer can confirm (`linkData`, follow state) are left out.
 */
export async function moveExternalSessionLink(input: Readonly<{
  credentials: StoredCredentials;
  sessionId: string;
  target: Pick<LinkedExternalSessionV1, 'machineId' | 'remoteSessionId' | 'source' | 'runtimeDescriptorV1'>;
  /** Before the new computer took over: everything said later is the Session's own. */
  movedAtMs: number;
}>): Promise<void> {
  const rawSession = await fetchSessionByIdCompat({
    reason: 'session-control', token: input.credentials.token, sessionId: input.sessionId,
  });
  if (!rawSession) throw Object.assign(new Error('Session not found'), { code: 'session_not_found' });
  await updateSessionMetadataWithRetry({
    token: input.credentials.token,
    credentials: input.credentials,
    sessionId: input.sessionId,
    rawSession,
    updater: (metadata) => {
      const current = resolveLinkedExternalSessionAuthorityV1(metadata);
      if (!current.ok || current.transcriptStorage !== 'direct') return metadata;
      const { agentId, qualifiedIdentity, followPolicyV1, lastKnownActivityAtMs, linkedAtMs } = current.linkedSession;
      return clearSessionStateFieldFromMetadata(buildLinkedExternalSessionMetadataV1(metadata, {
        v: 1,
        agentId,
        ...input.target,
        ...(qualifiedIdentity?.source.kind === input.target.source.kind ? { qualifiedIdentity } : {}),
        ...(followPolicyV1 ? { followPolicyV1 } : {}),
        ...(lastKnownActivityAtMs !== undefined ? { lastKnownActivityAtMs } : {}),
        // A follower on the old computer holds the old time and must not match the new link.
        linkedAtMs: Math.max(input.movedAtMs, (linkedAtMs ?? 0) + 1),
      }), 'runtime.externalAgent');
    },
  });
}
