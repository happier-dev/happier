import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { DiscussionAgentPublisherResponseV1Schema } from '@happier-dev/protocol/discussions/api';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { isRpcMethodNotAvailableError } from '@happier-dev/protocol/rpcErrors';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { StoredCredentials } from '@/persistence';
import { deferSessionRpcEncryption, resolveSessionTransportContext, SessionRpcTransportUnavailableError } from '@/session/services/resolveSessionTransportContext';
import { tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { callSessionRpc } from '@/session/transport/rpc/sessionRpc';

import type { DiscussionAgentPublisherPrivateRequestV1 } from './discussionAgentPublisher';

export async function relayDiscussionAgentPublication(
  credentials: StoredCredentials, serverHttpBaseUrl: string,
  publication: DiscussionAgentPublisherPrivateRequestV1, signal?: AbortSignal,
) {
  return await runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => {
    const { sessionId } = publication.request;
    const transportRequest = { reason: 'session-control' as const, credentials, idOrPrefix: sessionId, ...(signal ? { signal } : {}) };
    const send = async () => DiscussionAgentPublisherResponseV1Schema.parse(await callSessionRpc({
      token: credentials.token, sessionId, method: sessionId + ':' + SESSION_RPC_METHODS.DISCUSSION_AGENT_POST_V1,
      request: publication, timeoutMs: null, ...(signal ? { signal } : {}),
      ...deferSessionRpcEncryption(transportRequest),
    }));
    try {
      try {
        return await send();
      } catch (error) {
        if (!('approvedActionReplay' in publication) || !('operation' in publication.request)
          || !isRpcMethodNotAvailableError(error)) throw error;
      }

      const transport = await resolveSessionTransportContext(transportRequest);
      if (!transport.ok || transport.sessionId !== sessionId) {
        const code = transport.ok ? 'session_mismatch' : transport.code;
        throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code, effectAttempted: false });
      }
      const { requestInactiveSessionResume } = await import('@/session/services/requestInactiveSessionResume');
      const resumed = await requestInactiveSessionResume({
        credentials, sessionId, localId: publication.approvedActionReplay.artifactId,
        rawSession: transport.rawSession,
        metadata: tryDecryptSessionOwnerMetadataView({ credentials, sessionId, rawSession: transport.rawSession,
          accountEncryptionMode: transport.accountEncryptionCurrentness.mode, ...(transport.mode === 'e2ee' ? { ctx: transport.ctx } : {}) }) ?? {},
        sessionEncryptionMode: transport.mode, executionAuthority: 'account_automation', waitForReady: true,
        ...(signal ? { signal } : {}),
      });
      if (!resumed.ok) {
        const { projectSessionResumeActionFailure } = await import('@/session/transport/cliActionTransport');
        throw createActionExecuteFailureError(projectSessionResumeActionFailure(resumed.messageFromLaunch
          ? { ...resumed, message: resumed.code } : resumed));
      }
      return await send();
    } catch (error) {
      if (error instanceof SessionRpcTransportUnavailableError) return { v: 1 as const, ok: false as const, error: 'discussion_post_denied' as const };
      throw error;
    }
  });
}
