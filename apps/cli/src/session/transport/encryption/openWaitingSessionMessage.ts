import { readPendingQueueV2MessageByLocalIdFromServer } from '@/api/session/pendingQueueV2Transport';

import { openSessionMessageContent, SessionMessageContentError } from './sessionEncryptionContext';
import type { SessionStoredContentCryptoContext } from './sessionStoredContentCodec';

/**
 * What waits under this id, if it opens with the Session's own key: a message, or the person's Resume without one. A
 * Home can name a waiting entry but can't seal one, so a Machine starts an encrypted Session's Agent only for one that opens.
 */
export async function opensWaitingSessionMessage(params: Parameters<typeof readPendingQueueV2MessageByLocalIdFromServer>[0]
  & Readonly<{ crypto: SessionStoredContentCryptoContext }>): Promise<Readonly<{ personMessageAt?: number }> | null> {
  const { crypto, ...message } = params;
  const waiting = await readPendingQueueV2MessageByLocalIdFromServer(message);
  if (!waiting) return null;
  try {
    openSessionMessageContent({ ...crypto, content: waiting.content });
    return { personMessageAt: waiting.personMessageAt };
  } catch (error) {
    if (error instanceof SessionMessageContentError) return null;
    throw error;
  }
}
