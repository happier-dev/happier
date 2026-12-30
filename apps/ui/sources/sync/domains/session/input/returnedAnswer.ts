import { readSessionInputAuthority, readSessionInputRequest, type SessionInputReturnedAnswerV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { PendingMessage } from '@/sync/domains/state/storageTypes';
import { sessionMessageReplyKey } from './sessionMessageReplyKey';

export { readReturnedAnswer } from '@happier-dev/session-core/messages';

/** The request an answer belongs to. The result of started work answers no request. */
export function readReturnedAnswerRequestKey(answer: SessionInputReturnedAnswerV1): string | null {
    return answer.requestSessionId !== undefined && answer.requestLocalId !== undefined
        ? sessionMessageReplyKey({ sessionId: answer.requestSessionId, localId: answer.requestLocalId }) : null;
}

export function readReturnedAnswerWorkflowProvenance(answer: SessionInputReturnedAnswerV1 | null) {
    return answer?.answeredBy?.kind === 'workflow_invocation' ? answer.answeredBy : null;
}

/** An answer the host returns to the asking Agent. While it waits it carries the host's request; once delivered, its authority. */
export function readReturnedAnswerInputMeta(meta: unknown): SessionInputReturnedAnswerV1 | null {
    const admitted = readSessionInputAuthority(meta, 'stored') ?? readSessionInputRequest(meta, 'stored');
    return admitted?.v === 1 ? (admitted.returnedAnswer ?? null) : null;
}

/** A queued answer is readable at the same point as the pending transcript row. */
export function readPendingReturnedAnswer(message: PendingMessage): SessionInputReturnedAnswerV1 | null {
    if (message.pendingDecryptFailure?.kind === 'decrypt_failed' || message.pendingDecryption?.kind === 'loading') return null;
    return readReturnedAnswerInputMeta(message.rawRecord?.meta);
}
