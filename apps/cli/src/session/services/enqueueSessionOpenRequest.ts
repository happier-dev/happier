import { SESSION_OPEN_REQUEST_V1 } from '@happier-dev/protocol/sessions/pending/sessionOpenRequestV1';

import { enqueuePendingQueueV2MessageViaHttp } from '@/api/session/pendingQueueV2Transport';
import { sealSessionStoredContent, type SessionStoredContentCryptoContext } from '@/session/transport/encryption/sessionStoredContentCodec';

/** Resume for a Session that runs on someone else's computer: the request waits at the Home, as a message to it would. */
export async function enqueueSessionOpenRequest(params: Readonly<{
  crypto: SessionStoredContentCryptoContext;
  token: string;
  sessionId: string;
  localId: string;
  signal?: AbortSignal;
}>): Promise<void> {
  const { crypto, token, sessionId, localId, signal } = params;
  // The same request sent twice carries the same bytes, so the Home recognizes it.
  const content = sealSessionStoredContent({ ...crypto, payload: SESSION_OPEN_REQUEST_V1, idempotencyKey: `session-input:v1:${sessionId}:${localId}` });
  await enqueuePendingQueueV2MessageViaHttp({ token, sessionId, ...(signal ? { signal } : {}),
    body: { localId, ...(content.t === 'encrypted' ? { ciphertext: content.c } : { content }), messageRole: 'user',
      requestedAction: { v: 1, kind: 'enqueue' }, resumeWhenAvailable: true } });
}
