import { clearSessionStateFieldFromMetadata } from '@happier-dev/agents/session/state/metadataWriters';
import type { LinkedExternalSessionV1 } from '@happier-dev/protocol';
import { buildLinkedExternalSessionMetadataV1, removeLinkedExternalSessionMetadataV1, resolveLinkedExternalSessionAuthorityV1 } from '@happier-dev/protocol/sessions/external/linked-metadata';

import type { StoredCredentials } from '@/persistence';
import { updateSessionMetadataWithRetry } from '@/session/metadata/updateSessionMetadataWithRetry';
import { fetchSessionByIdCompat } from '@/session/transport/http/sessionsHttp';

/**
 * A saved handoff retires the external link. A Direct handoff moves it to the
 * new computer, dropping the link data and follow status from the old computer.
 */
export async function settleExternalSessionHandoffLink(input: Readonly<{
  credentials: StoredCredentials;
  sessionId: string;
  relocation: Readonly<{
    target: Pick<LinkedExternalSessionV1, 'machineId' | 'remoteSessionId' | 'source' | 'runtimeDescriptorV1'>;
    /** Before the new computer took over: everything said later is the Session's own. */
    movedAtMs: number;
  }> | null;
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
      const { relocation } = input;
      if (!relocation) {
        return clearSessionStateFieldFromMetadata(removeLinkedExternalSessionMetadataV1(metadata), 'runtime.externalAgent');
      }
      const { agentId, qualifiedIdentity, followPolicyV1, lastKnownActivityAtMs, linkedAtMs } = current.linkedSession;
      return clearSessionStateFieldFromMetadata(buildLinkedExternalSessionMetadataV1(metadata, {
        v: 1,
        agentId,
        ...relocation.target,
        ...(qualifiedIdentity?.source.kind === relocation.target.source.kind ? { qualifiedIdentity } : {}),
        ...(followPolicyV1 ? { followPolicyV1 } : {}),
        ...(lastKnownActivityAtMs !== undefined ? { lastKnownActivityAtMs } : {}),
        // A follower on the old computer holds the old time and must not match the new link.
        linkedAtMs: Math.max(relocation.movedAtMs, (linkedAtMs ?? 0) + 1),
      }), 'runtime.externalAgent');
    },
  });
}
