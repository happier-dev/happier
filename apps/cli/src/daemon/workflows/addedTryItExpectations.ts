import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import type { ReviewRoundBindingV1 } from '@happier-dev/protocol/reviews/reviewRoundBindingV1';
import { readReviewTryItAddedExpectationV1, type ReviewTryItAddedExpectationV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';

import type { SessionMessageContent } from '@/api/types';
import { discardPendingQueueV2Messages, listPendingQueueV2LocalIdsFromServer, readPendingQueueV2MessageContentByLocalIdFromServer, withdrawPendingQueueV2Message } from '@/api/session/pendingQueueV2Transport';
import type { StoredCredentials } from '@/persistence';
import { fetchEncryptedTranscriptMessagesPage, MAX_TRANSCRIPT_MESSAGES_PAGE_SIZE } from '@/session/replay/fetchEncryptedTranscriptMessages';
import { decryptSessionPayload, type SessionEncryptionContext } from '@/session/transport/encryption/sessionEncryptionContext';

import { isEnrolledRunCredentials } from './enrolledStepSession';

/**
 * The expectations a person added to this round, from the tester's own Session: the messages it received, and those
 * still waiting when it finished. A waiting one is withdrawn, or it would start a turn whose result nobody reads.
 */
export async function readAddedTryItExpectations(input: Readonly<{
  credentials: StoredCredentials; sessionId: string; ctx: SessionEncryptionContext | null; round: ReviewRoundBindingV1; signal?: AbortSignal;
}>): Promise<readonly ReviewTryItAddedExpectationV1[] | null> {
  const { credentials, ctx, round, sessionId, signal } = input;
  const { token } = credentials;
  const added = new Map<string, ReviewTryItAddedExpectationV1>();
  const isAdded = (localId: unknown) => readReviewTryItAddedExpectationV1(round, { localId, displayText: 'any' }) !== null;
  const keep = (localId: unknown, content: SessionMessageContent | null) => {
    if (!content || (content.t === 'encrypted') !== (ctx !== null)) return;
    const opened = readRecord(content.t === 'plain' ? content.v : decryptSessionPayload({ ctx: ctx!, ciphertextBase64: content.c }));
    const expectation = readReviewTryItAddedExpectationV1(round, { localId, displayText: readRecord(opened.meta).displayText });
    if (expectation) added.set(expectation.scenarioId, expectation);
  };
  try {
    // Waiting messages first: one the Agent takes in between is then found in the transcript.
    for (const localId of (await listPendingQueueV2LocalIdsFromServer({ token, sessionId })).filter(isAdded)) {
      keep(localId, await readPendingQueueV2MessageContentByLocalIdFromServer({ token, sessionId, localId, ...(signal ? { signal } : {}) }));
      await (isEnrolledRunCredentials(credentials)
        ? discardPendingQueueV2Messages({ token, sessionId, localIds: [localId], reason: 'session_input_cancelled' })
        : withdrawPendingQueueV2Message({ token, sessionId, localId, ...(signal ? { signal } : {}),
          resolveAuthorizationHeaders: () => ({ Authorization: `Bearer ${token}` }) })).catch(() => undefined);
    }
    let afterSeq = 0;
    let more = true;
    while (more) {
      const page = await fetchEncryptedTranscriptMessagesPage({ token, sessionId, role: 'user', scope: 'main', afterSeq,
        limit: MAX_TRANSCRIPT_MESSAGES_PAGE_SIZE, ...(signal ? { signal } : {}) });
      for (const { localId, content } of page.messages) if (isAdded(localId)) keep(localId, content);
      const next = page.nextAfterSeq ?? afterSeq;
      more = page.hasMore && next > afterSeq;
      afterSeq = next;
    }
    return [...added.values()];
  } catch {
    signal?.throwIfAborted();
    return null;
  }
}
