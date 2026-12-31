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

type QuestionManagerPolicyInput = Readonly<{
    questionV1?: Pick<SessionQuestionContextV1, 'lasting' | 'mode' | 'type'>;
    questionKind?: SessionQuestionKindV1;
    isSecret?: boolean;
}>;

function doesWorkerQuestionWakeManager(input: QuestionManagerPolicyInput, worker: QuestionSessionSnapshot): boolean {
    // A lead that a question doesn't wake would leave it unanswered until its next turn, so the person is asked.
    return !!worker.managerPolicy && resolveFollowDeliveryV1({ policies: [worker.managerPolicy],
            event: resolveRequestFollowEventV1({ requestKind: 'user_action', questionV1: input.questionV1 }) }).session.wake;
}

function resolveEligibleQuestionManager(worker: QuestionSessionSnapshot, manager: QuestionSessionSnapshot | null): SessionQuestionHandlerV1 {
    return manager && manager.accountId === worker.accountId && manager.available && manager.answersWorkerQuestions
        ? { kind: 'session', sessionId: manager.sessionId }
        : { kind: 'person' };
}

export async function resolveInitialQuestionHandler(input: QuestionManagerPolicyInput & Readonly<{
    sessionId: string;
    readSession: QuestionSessionReader;
}>): Promise<SessionQuestionHandlerV1> {
    if (readAgentQuestionAnswerRefusalV1({ kind: 'user_action', ...input })) return { kind: 'person' };
    const worker = await input.readSession(input.sessionId);
    if (!worker?.managerSessionId || worker.managerSessionId === worker.sessionId || !doesWorkerQuestionWakeManager(input, worker)) return { kind: 'person' };
    return resolveEligibleQuestionManager(worker, await input.readSession(worker.managerSessionId));
}

/** Read the new relation through the asker's own Home before changing handler custody. */
export async function readQuestionManagerMove(input: Readonly<{
    sessionId: string;
    previousManagerSessionId?: string | null;
    readSession: QuestionSessionReader;
}>) {
    const worker = await input.readSession(input.sessionId);
    if (!worker?.managerSessionId || worker.managerSessionId === worker.sessionId) return null;
    const manager = await input.readSession(worker.managerSessionId);
    if (!manager || manager.accountId !== worker.accountId) return null;
    return async (holderSessionId: string, question: QuestionManagerPolicyInput): Promise<SessionQuestionHandlerV1 | null> => {
        if (holderSessionId === manager.sessionId) return null;
        // A passed-up question may already belong to an ancestor. On reconnect
        // there is no previous direct lead to distinguish it from a replaced lead.
        if (holderSessionId !== input.previousManagerSessionId
            && await readSameAccountQuestionManager(worker, holderSessionId, id => id === manager.sessionId
                ? Promise.resolve(manager) : input.readSession(id))) return null;
        return !readAgentQuestionAnswerRefusalV1({ kind: 'user_action', ...question }) && doesWorkerQuestionWakeManager(question, worker)
            ? resolveEligibleQuestionManager(worker, manager) : { kind: 'person' };
    };
}

/** A question may be given only to another Session or Bot of the asking Session's own Account. */
export async function isQuestionHandoverSession(input: Readonly<{
    sessionId: string;
    holderSessionId: string;
    accountId: string;
    readSession: QuestionSessionReader;
}>): Promise<boolean> {
    if (input.holderSessionId === input.sessionId) return false;
    const [asker, holder] = await Promise.all([input.readSession(input.sessionId), input.readSession(input.holderSessionId)]);
    return asker?.accountId === input.accountId && holder?.sessionId === input.holderSessionId && holder.accountId === input.accountId;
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
    // A person gave the question to exactly this Session: no manager chain and no manager setting decides.
    if (input.handler.handover) return await isQuestionHandoverSession({ ...input, holderSessionId: input.callerSessionId });
    const worker = await input.readSession(input.sessionId);
    if (!worker || worker.accountId !== input.accountId) return false;
    return (await readSameAccountQuestionManager(worker, input.callerSessionId, input.readSession))?.answersWorkerQuestions === true;
}

async function readSameAccountQuestionManager(
    worker: QuestionSessionSnapshot,
    holderSessionId: string,
    readSession: QuestionSessionReader,
): Promise<QuestionSessionSnapshot | null> {
    const seen = new Set([worker.sessionId]);
    let managerId = worker.managerSessionId;
    while (managerId && !seen.has(managerId)) {
        seen.add(managerId);
        const manager = await readSession(managerId);
        if (!manager || manager.accountId !== worker.accountId) return null;
        if (manager.sessionId === holderSessionId) return manager;
        managerId = manager.managerSessionId;
    }
    return null;
}
