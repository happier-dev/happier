import { readPendingQueueV2MessageContentByLocalIdFromServer } from '@/api/session/pendingQueueV2Transport';

import { openSessionMessageContent, SessionMessageContentError } from './sessionEncryptionContext';
import type { SessionStoredContentCryptoContext } from './sessionStoredContentCodec';

/**
 * Whether the message a Home says is waiting opens with the Session's own key. A Home can name a waiting message but
 * can't seal one, so a Machine starts an encrypted Session's Agent only for a message that opens.
 */
export async function opensWaitingSessionMessage(params: Parameters<typeof readPendingQueueV2MessageContentByLocalIdFromServer>[0]
  & Readonly<{ crypto: SessionStoredContentCryptoContext }>): Promise<boolean> {
  const { crypto, ...message } = params;
  const content = await readPendingQueueV2MessageContentByLocalIdFromServer(message);
  if (!content) return false;
  try {
    openSessionMessageContent({ ...crypto, content });
    return true;
  } catch (error) {
    if (error instanceof SessionMessageContentError) return false;
    throw error;
  }
}
