import { readSessionInputAuthority, readSessionInputRequest, type SessionInputReturnedAnswerV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';

export { readReturnedAnswer } from '@happier-dev/session-core/messages';

export function readReturnedAnswerWorkflowProvenance(answer: SessionInputReturnedAnswerV1 | null) {
    return answer?.answeredBy?.kind === 'workflow_invocation' ? answer.answeredBy : null;
}

/** An answer the host returns to the asking Agent. While it waits it carries the host's request; once delivered, its authority. */
export function readReturnedAnswerInputMeta(meta: unknown): SessionInputReturnedAnswerV1 | null {
    const admitted = readSessionInputAuthority(meta, 'stored') ?? readSessionInputRequest(meta, 'stored');
    return admitted?.v === 1 ? (admitted.returnedAnswer ?? null) : null;
}
