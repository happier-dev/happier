import { isSessionOpenRequestV1 } from '@happier-dev/protocol/sessions/pending/sessionOpenRequestV1';
import { readPendingQueueV2MessageContentByLocalIdFromServer } from '@/api/session/pendingQueueV2Transport';

import { openSessionMessageContent, SessionMessageContentError } from './sessionEncryptionContext';
import type { SessionStoredContentCryptoContext } from './sessionStoredContentCodec';

/**
 * What waits under this id, if it opens with the Session's own key: a message, or the person's Resume without one. A
 * Home can name a waiting entry but can't seal one, so a Machine starts an encrypted Session's Agent only for one that opens.
 */
export async function opensWaitingSessionMessage(params: Parameters<typeof readPendingQueueV2MessageContentByLocalIdFromServer>[0]
  & Readonly<{ crypto: SessionStoredContentCryptoContext }>): Promise<'message' | 'open' | null> {
  const { crypto, ...message } = params;
  const content = await readPendingQueueV2MessageContentByLocalIdFromServer(message);
  if (!content) return null;
  try {
    return isSessionOpenRequestV1(openSessionMessageContent({ ...crypto, content })) ? 'open' : 'message';
  } catch (error) {
    if (error instanceof SessionMessageContentError) return null;
    throw error;
  }
}
