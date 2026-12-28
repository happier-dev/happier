import type { Message } from '@happier-dev/session-core/messages';
import { readSessionInputAuthority, readSessionInputRequest, type SessionInputReturnedAnswerV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';

/** Protected return facts, shared by the transcript quote and its derived request index. */
export function readReturnedAnswer(message: Message): SessionInputReturnedAnswerV1 | null {
    if (message.kind !== 'user-text') return null;
    const authority = readSessionInputAuthority(message.meta, 'stored');
    return authority?.v === 1 ? (authority.returnedAnswer ?? null) : null;
}

export function readReturnedAnswerWorkflowProvenance(answer: SessionInputReturnedAnswerV1 | null) {
    return answer?.answeredBy?.kind === 'workflow_invocation' ? answer.answeredBy : null;
}

/** An answer the host returns to the asking Agent. While it waits it carries the host's request; once delivered, its authority. */
export function readReturnedAnswerInputMeta(meta: unknown): SessionInputReturnedAnswerV1 | null {
    const admitted = readSessionInputAuthority(meta, 'stored') ?? readSessionInputRequest(meta, 'stored');
    return admitted?.v === 1 ? (admitted.returnedAnswer ?? null) : null;
}
