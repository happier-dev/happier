import { z } from 'zod/mini';
import { pendingRequestOccurrenceKey } from '@happier-dev/session-core/pending';
import { buildAgentRequestSemanticSummary } from '@happier-dev/protocol/activity/agentRequestSummary';
import { formatStructuredQuestionAnswer, StructuredQuestionAnswerDetailsV1Schema, StructuredQuestionAnswersV1Schema,
    type StructuredQuestionAnswerDetailsV1, type StructuredQuestionAnswersV1 } from '@happier-dev/protocol/tools/structuredQuestionAnswersV1';
import { SessionMessageProvenanceV2Schema } from '@happier-dev/protocol/sessions/messages/sessionMessageProvenanceV1';
import { SessionAnswerConsentOutcomeV1Schema, SessionQuestionContextV1Schema, SessionQuestionHandlerV1Schema } from '@happier-dev/protocol/sessions/permissions/v1';
import { WorkerDirectionOccurrenceV1Schema } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import { readRunScopedExecutionPermissionRequestIdentity } from '@happier-dev/protocol/execution/runs/runPrimitives';
import type { StoredCredentials } from '@/persistence';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { deliverSessionMessageReply, deriveQuestionReplyLocalId } from '@/session/services/sessionMessageReply';
import { asHostProtocolZod } from '@/plugins/runtime/protocolComposableZodAdapter';
import type { AgentStateRequestStore } from './agentStateRequestStore';
import { isAgentStructuredQuestionRequest, isExecutionRunWaitQuestion } from './requestKind';
import { ActionRequestAttributionV1Schema } from '@happier-dev/protocol/actions/actionRequestAttributionSchemaV1';
import type { ActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';

const QuestionResponseTarget = z.strictObject({
    kind: z.literal('session_question_answer'),
    sessionId: z.string().check(z.minLength(1)),
    sourceTurnId: z.optional(z.string().check(z.minLength(1))),
    sourceInputId: z.optional(z.string().check(z.minLength(1))),
    /** Whose turn asked. A turn that no message started has nothing else that names its person. */
    actionRequestAttributionV1: z.optional(asHostProtocolZod(ActionRequestAttributionV1Schema)),
});

/** What a person reads for the payload the Agent receives: each question with its answer, worded like the answered card. */
function readableQuestionAnswer(question: unknown, answers: StructuredQuestionAnswersV1,
    details: StructuredQuestionAnswerDetailsV1 | undefined): string {
    return buildAgentRequestSemanticSummary({ kind: 'user_action', toolName: 'AskUserQuestion', toolInput: question }).questions.map(asked => {
        const chosen = (answers[asked.answerKey] ?? []).map(value => asked.choices.find(choice => choice.value === value)?.label ?? value);
        return `${asked.header ?? asked.question}\n${formatStructuredQuestionAnswer(chosen, details?.[asked.answerKey])}`;
    }).join('\n\n');
}

const QuestionReplyHeader = z.object({
        requestId: z.string(),
        context: z.optional(SessionQuestionContextV1Schema),
        reportsOccurrence: z.optional(WorkerDirectionOccurrenceV1Schema),
        turnId: z.optional(z.string()),
        requestCreatedAt: z.optional(z.number()),
        disposition: z.optional(z.literal('later')),
});

export function readWaitingTurnFromQuestionReply(input: Readonly<{
    sessionId: string;
    localId: string;
    text: string;
    returnedAnswer?: import('@happier-dev/protocol/sessions/messages/sessionInputAdmission').SessionInputReturnedAnswerV1;
    readOutstanding: (requestId: string) => Readonly<{ turnId?: string; createdAt?: number; questionV1?: { mode: string } }> | undefined;
}>): string | undefined {
    let payload: unknown;
    try {
        payload = JSON.parse(input.text);
    } catch {
        return undefined;
    }
    const header = QuestionReplyHeader.safeParse(payload);
    if (!header.success) return undefined;
    const { requestId, context, reportsOccurrence, turnId, requestCreatedAt, disposition } = header.data;
    const address = { requestSessionId: input.sessionId, requestLocalId: requestId, sessionId: input.sessionId };
    if (input.returnedAnswer) {
        const answer = input.returnedAnswer;
        if (answer.requestSessionId !== input.sessionId || answer.requestLocalId !== requestId
            || answer.outcome !== 'answer' || answer.delivery !== 'wake' || context?.mode !== 'wait'
            || reportsOccurrence?.kind !== 'question_answer' || reportsOccurrence.requestId !== requestId
            || !reportsOccurrence.turnId) return undefined;
        const questionOccurrenceKey = pendingRequestOccurrenceKey({
            sessionId: input.sessionId, requestId, turnId: reportsOccurrence.turnId, requestCreatedAt: reportsOccurrence.createdAt,
        });
        return input.localId === deriveQuestionReplyLocalId(address)
            || input.localId === deriveQuestionReplyLocalId({ ...address, questionOccurrenceKey })
            ? reportsOccurrence.turnId : undefined;
    }
    if (disposition !== 'later' || !turnId || requestCreatedAt === undefined) return undefined;
    const request = input.readOutstanding(requestId);
    if (request?.questionV1?.mode !== 'wait' || request.turnId !== turnId || request.createdAt !== requestCreatedAt) return undefined;
    const questionOccurrenceKey = pendingRequestOccurrenceKey({ sessionId: input.sessionId, requestId, turnId, requestCreatedAt });
    return input.localId === deriveQuestionReplyLocalId({ ...address, requestKind: 'question_deferred', questionOccurrenceKey })
        ? turnId : undefined;
}

/** Adapt the existing durable response target to S3's sole returned-information owner. */
export function registerSessionQuestionAnswerDelivery(input: Pick<Parameters<typeof deliverSessionMessageReply>[0],
    'exactSessionMaterial' | 'targetMachineId' | 'machineAdmissionTransport'> & Readonly<{
    store: Pick<AgentStateRequestStore, 'registerResponseTargetHandler'>;
    sessionId: string;
    serverUrl: string;
    readCredentials: () => Promise<StoredCredentials | null>;
    /** Resolve only this question's admitted turn, including after host recovery; without one, the last other person who wrote. */
    readAdmittedCause: (source: Readonly<{ sourceTurnId?: string; sourceInputId?: string }>) => Promise<ActionRequestAttributionV1 | undefined>;
    signal: AbortSignal;
}>): () => void {
    type Delivery = Parameters<typeof deliverSessionMessageReply>[0];
    const deliver = async (target: z.infer<typeof QuestionResponseTarget>, delivery: Pick<Delivery,
        'requestLocalId' | 'questionOccurrenceKey' | 'mode' | 'outcome' | 'requestKind'
        | 'recipient' | 'message' | 'displayText' | 'answeredBy' | 'senderSessionId'>) => {
        const credentials = await input.readCredentials();
        if (!credentials || input.signal.aborted) return false;
        const result = await runWithServerHttpBaseUrl(input.serverUrl, async () => {
            const actionRequestAttributionV1 = target.actionRequestAttributionV1 ?? await input.readAdmittedCause(target);
            if (input.signal.aborted) return { ok: false } as const;
            return deliverSessionMessageReply({
                ...delivery, credentials, sessionId: input.sessionId, requestSessionId: input.sessionId,
                ...(actionRequestAttributionV1 ? { actionRequestAttributionV1 } : {}),
                ...(input.exactSessionMaterial ? { exactSessionMaterial: input.exactSessionMaterial } : {}),
                ...(input.targetMachineId ? { targetMachineId: input.targetMachineId } : {}),
                ...(input.machineAdmissionTransport ? { machineAdmissionTransport: input.machineAdmissionTransport } : {}),
                signal: input.signal,
            });
        });
        return result.ok && !('suppressed' in result && result.suppressed === true);
    };
    const routeQuestion = (requestId: string, row: Readonly<{ turnId?: unknown; createdAt?: unknown }>, byOccurrence: boolean) => {
        const run = readRunScopedExecutionPermissionRequestIdentity(requestId);
        return {
            recipient: run ? { kind: 'execution_run' as const, runId: run.runId } : undefined,
            questionOccurrenceKey: byOccurrence ? pendingRequestOccurrenceKey({
                ...(run ? { runId: run.runId } : { sessionId: input.sessionId }),
                requestId,
                turnId: typeof row.turnId === 'string' ? row.turnId : undefined,
                requestCreatedAt: typeof row.createdAt === 'number' ? row.createdAt : undefined,
            }) : undefined,
        };
    };
    return input.store.registerResponseTargetHandler('session_question_answer', async dispatch => {
        const target = QuestionResponseTarget.safeParse(dispatch.responseTarget);
        if (!target.success || target.data.sessionId !== input.sessionId) return false;
        const row = dispatch.completedRequest;
        if (!isAgentStructuredQuestionRequest({ toolName: typeof row.tool === 'string' ? row.tool : '',
            ...(typeof row.kind === 'string' ? { kind: row.kind } : {}),
            ...(typeof row.source === 'string' ? { source: row.source } : {}),
            questionV1: row.questionV1 })) return false;
        // Explicit withdrawal is terminal, not another message to the asker.
        if (row.status === 'canceled' || row.status === 'denied') return true;
        if (row.status !== 'approved' || input.signal.aborted) return false;
        const question = SessionQuestionContextV1Schema.safeParse(row.questionV1 ?? { mode: 'wait', lasting: false });
        const consentOutcome = SessionAnswerConsentOutcomeV1Schema.safeParse(row.answerConsentOutcome);
        const answers = StructuredQuestionAnswersV1Schema.safeParse(row.structuredAnswersV1 ?? row.answers ?? (consentOutcome.success ? {} : undefined));
        const answerDetails = row.answerDetails === undefined ? undefined : StructuredQuestionAnswerDetailsV1Schema.safeParse(row.answerDetails);
        const actor = row.answeredBy === undefined ? undefined : SessionQuestionHandlerV1Schema.safeParse(row.answeredBy);
        const workflow = actor?.success && actor.data.kind === 'automation'
            ? SessionMessageProvenanceV2Schema.safeParse(row.answeredByWorkflow) : undefined;
        if (!question.success || !answers.success || (answerDetails && !answerDetails.success) || (actor && !actor.success)) return false;
        const displayText = readableQuestionAnswer(row.arguments, answers.data, answerDetails?.data);
        const route = routeQuestion(dispatch.requestId, row, row.questionReplyByOccurrence === true);
        const reportsOccurrence = route.recipient ? null : WorkerDirectionOccurrenceV1Schema.safeParse({
            kind: 'question_answer', requestId: dispatch.requestId, turnId: row.turnId, createdAt: row.createdAt,
        });
        return deliver(target.data, {
            requestLocalId: dispatch.requestId, mode: question.data.mode, outcome: 'answer',
            ...route,
            message: JSON.stringify({ requestId: dispatch.requestId, question: row.arguments,
                context: question.data, answers: answers.data,
                ...(consentOutcome.success ? { answerConsentOutcome: consentOutcome.data } : {}),
                ...(reportsOccurrence?.success ? { reportsOccurrence: reportsOccurrence.data } : {}),
                ...(answerDetails?.success ? { answerDetails: answerDetails.data } : {}) }),
            ...(displayText ? { displayText } : {}),
            ...(workflow?.success ? { answeredBy: workflow.data } : actor?.success && actor.data.kind === 'session' ? {
                senderSessionId: actor.data.sessionId,
                answeredBy: { v: 1 as const, kind: 'happierSession' as const,
                    sourceSessionId: actor.data.sessionId, via: 'action' as const },
            } : actor?.success && actor.data.kind === 'person' && actor.data.accountId ? {
                answeredBy: { v: 1 as const, kind: 'happierApp' as const,
                    actor: { kind: 'person' as const, accountId: actor.data.accountId } },
            } : {}),
        });
    }, {
        application: 'beforeCompletion',
        appliesTo: isExecutionRunWaitQuestion,
        onQuestionDeferred: async ({ requestId, responseTarget, request }) => {
            const target = QuestionResponseTarget.safeParse(responseTarget);
            if (!target.success || target.data.sessionId !== input.sessionId || !request.questionV1) return false;
            return deliver(target.data, {
                requestLocalId: requestId, requestKind: 'question_deferred',
                ...routeQuestion(requestId, request, true),
                mode: request.questionV1.mode, outcome: 'pass', displayText: '',
                message: JSON.stringify({ requestId, turnId: request.turnId, requestCreatedAt: request.createdAt,
                    disposition: 'later', instruction: 'Keep this question open for the person, do not ask it again, and continue any independent work.' }),
            });
        },
    });
}
