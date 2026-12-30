import { resolveFollowDeliveryV1, resolveRequestFollowEventV1, type FollowPolicyV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowPolicyV1';
import { readAgentQuestionAnswerRefusalV1, type SessionQuestionContextV1, type SessionQuestionHandlerV1, type SessionQuestionKindV1 } from '@happier-dev/protocol/sessions/permissions/questionV1';

/** Facts opened by the bound Session's authenticated transport, not an agent payload. */
export type QuestionSessionSnapshot = Readonly<{
    sessionId: string;
    accountId: string;
    managerSessionId: string | null;
    /** How much the lead hears from this Session; null without a lead or when it couldn't be read. */
    managerPolicy: FollowPolicyV1 | null;
    active?: boolean;
    available: boolean;
    answersWorkerQuestions: boolean;
}>;

export type QuestionSessionReader = (sessionId: string) => Promise<QuestionSessionSnapshot | null>;

export async function resolveOfflineQuestionHandler(input: Readonly<{
    managerSessionId: string;
    readSession: QuestionSessionReader;
}>): Promise<SessionQuestionHandlerV1 | null> {
    const manager = await input.readSession(input.managerSessionId);
    return manager?.sessionId === input.managerSessionId && manager.active === false ? { kind: 'person' } : null;
}

export async function resolveInitialQuestionHandler(input: Readonly<{
    sessionId: string;
    questionV1?: Pick<SessionQuestionContextV1, 'lasting' | 'mode' | 'type'>;
    questionKind?: SessionQuestionKindV1;
    isSecret?: boolean;
    readSession: QuestionSessionReader;
}>): Promise<SessionQuestionHandlerV1> {
    if (readAgentQuestionAnswerRefusalV1({ kind: 'user_action', ...input })) return { kind: 'person' };
    const worker = await input.readSession(input.sessionId);
    if (!worker?.managerSessionId || worker.managerSessionId === worker.sessionId) return { kind: 'person' };
    // A lead that a question doesn't wake would leave it unanswered until its next turn, so the person is asked.
    if (!worker.managerPolicy || !resolveFollowDeliveryV1({ policies: [worker.managerPolicy],
        event: resolveRequestFollowEventV1({ requestKind: 'user_action', questionV1: input.questionV1 }) }).session.wake) return { kind: 'person' };
    const manager = await input.readSession(worker.managerSessionId);
    return manager && manager.accountId === worker.accountId && manager.available && manager.answersWorkerQuestions
        ? { kind: 'session', sessionId: manager.sessionId }
        : { kind: 'person' };
}

export async function admitManagerQuestionAnswer(input: Readonly<{
    sessionId: string;
    callerSessionId: string;
    accountId: string;
    handler: SessionQuestionHandlerV1;
    question: boolean;
    readSession: QuestionSessionReader;
}>): Promise<boolean> {
    if (!input.question || input.handler.kind !== 'session'
        || input.handler.sessionId !== input.callerSessionId || input.callerSessionId === input.sessionId) return false;
    const worker = await input.readSession(input.sessionId);
    if (!worker || worker.accountId !== input.accountId) return false;
    const seen = new Set([input.sessionId]);
    let managerId = worker.managerSessionId;
    while (managerId && !seen.has(managerId)) {
        seen.add(managerId);
        const manager = await input.readSession(managerId);
        if (!manager || manager.accountId !== worker.accountId) return false;
        if (manager.sessionId === input.callerSessionId) return manager.answersWorkerQuestions;
        managerId = manager.managerSessionId;
    }
    return false;
}
