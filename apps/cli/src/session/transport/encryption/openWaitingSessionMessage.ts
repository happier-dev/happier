import { readSessionMessageModelSelectionV1 } from '@happier-dev/protocol/providers/selection/v1';
import type { SessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';

import { readPendingQueueV2MessageByLocalIdFromServer } from '@/api/session/pendingQueueV2Transport';

import { openSessionMessageContent, SessionMessageContentError } from './sessionEncryptionContext';
import type { SessionStoredContentCryptoContext } from './sessionStoredContentCodec';

/**
 * What waits under this id, if it opens with the Session's own key: a message, or the person's Resume without one. A
 * Home can name a waiting entry but can't seal one, so a Machine starts an encrypted Session's Agent only for one that opens.
 */
export async function opensWaitingSessionMessage(params: Parameters<typeof readPendingQueueV2MessageByLocalIdFromServer>[0]
  & Readonly<{ crypto: SessionStoredContentCryptoContext; readModel?: boolean }>)
  : Promise<Readonly<{ personMessageAt?: number; personModelSelection?: SessionModelSelection }> | null> {
  const { crypto, readModel, ...message } = params;
  const waiting = await readPendingQueueV2MessageByLocalIdFromServer(message);
  if (!waiting) return null;
  try {
    const content = openSessionMessageContent({ ...crypto, content: waiting.content });
    const { personMessageAt } = waiting;
    // An owner's explicit start may give someone else's message a personMessageAt at the same time it was created.
    if (readModel && personMessageAt !== undefined && personMessageAt === waiting.createdAt
      && !waiting.startAskedByOwner && !waiting.sentWithLimitedAccess
      && content && typeof content === 'object' && 'role' in content && content.role === 'user' && 'meta' in content) {
      const model = readSessionMessageModelSelectionV1(content.meta);
      if (model.status === 'valid') return { personMessageAt, personModelSelection: model.selection };
    }
    return { personMessageAt };
  } catch (error) {
    if (error instanceof SessionMessageContentError) return null;
    throw error;
  }
}
