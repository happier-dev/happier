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
import { deliverSessionMessageReply } from '@/session/services/sessionMessageReply';
import { asHostProtocolZod } from '@/plugins/runtime/protocolComposableZodAdapter';
import type { AgentStateRequestStore } from './agentStateRequestStore';
import { isAgentStructuredQuestionRequest, isExecutionRunWaitQuestion } from './requestKind';
import { ActionRequestAttributionV1Schema } from '@happier-dev/protocol/actions/actionRequestAttributionSchemaV1';
import { materializeActionRequestAttributionV1, type ActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import type { SessionInputAdmissionResultV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { AgentState } from '@/api/types';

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

type ReplyDelivery = Parameters<typeof deliverSessionMessageReply>[0];

function readCompletedQuestionAnswer(row: Readonly<{
    structuredAnswersV1?: unknown;
    answers?: unknown;
    answerConsentOutcome?: unknown;
    answerDetails?: unknown;
}>) {
    const consentOutcome = SessionAnswerConsentOutcomeV1Schema.safeParse(row.answerConsentOutcome).data;
    const answers = StructuredQuestionAnswersV1Schema.safeParse(row.structuredAnswersV1 ?? row.answers ?? (consentOutcome ? {} : undefined));
    const answerDetails = row.answerDetails === undefined ? undefined : StructuredQuestionAnswerDetailsV1Schema.safeParse(row.answerDetails);
    if (!answers.success || (answerDetails && !answerDetails.success)) return null;
    return { answers: answers.data, answerDetails: answerDetails?.data, consentOutcome };
}

function readQuestionAnswerSender(row: Readonly<{ answeredBy?: unknown; answeredByWorkflow?: unknown }>): Readonly<{
    delivery: Pick<ReplyDelivery, 'answeredBy' | 'senderSessionId'>;
    personAccountId?: string;
}> | null {
    const parsed = row.answeredBy === undefined ? undefined : SessionQuestionHandlerV1Schema.safeParse(row.answeredBy);
    if (parsed && !parsed.success) return null;
    const actor = parsed?.data;
    if (actor?.kind === 'session') return { delivery: {
        senderSessionId: actor.sessionId,
        answeredBy: { v: 1, kind: 'happierSession', sourceSessionId: actor.sessionId, via: 'action' },
    } };
    if (actor?.kind === 'person' && actor.accountId) return {
        personAccountId: actor.accountId,
        delivery: { answeredBy: { v: 1, kind: 'happierApp', actor: { kind: 'person', accountId: actor.accountId } } },
    };
    const workflow = actor?.kind === 'automation' ? SessionMessageProvenanceV2Schema.safeParse(row.answeredByWorkflow).data : undefined;
    return { delivery: workflow ? { answeredBy: workflow } : {} };
}

/** Return the native formatting of an answered occurrence to the runtime that asked. */
export async function deliverRunToolAnswer(input: Pick<Parameters<typeof deliverSessionMessageReply>[0],
    'exactSessionMaterial' | 'targetMachineId' | 'machineAdmissionTransport' | 'signal'> & Readonly<{
    requestId: string;
    localId: string;
    text: string;
    sessionId: string;
    serverId: string | null | undefined;
    serverUrl: string;
    readCredentials: () => Promise<StoredCredentials | null>;
    row: NonNullable<AgentState['completedRequests']>[string] | undefined;
}>): Promise<SessionInputAdmissionResultV1> {
    const run = readRunScopedExecutionPermissionRequestIdentity(input.requestId);
    const row = input.row;
    if (!run || row?.status !== 'approved' || !isAgentStructuredQuestionRequest({
        toolName: row.tool, kind: row.kind, source: row.source, questionV1: row.questionV1,
    })) return { status: 'rejected', code: 'session_input_invalid' };
    const answer = readCompletedQuestionAnswer(row);
    const sender = readQuestionAnswerSender(row);
    if (!answer || !sender) return { status: 'rejected', code: 'session_input_invalid' };
    const credentials = await input.readCredentials();
    if (!credentials || !input.serverId) return { status: 'rejected', code: 'session_input_target_unavailable' };
    const person = sender.personAccountId;
    const actionRequestAttributionV1 = materializeActionRequestAttributionV1({
        requestRef: input.localId,
        requester: person ? { serverId: input.serverId, accountId: person } : null,
        persona: { serverId: input.serverId, sessionId: input.sessionId },
        origin: null,
    });
    const result = await runWithServerHttpBaseUrl(input.serverUrl, () => deliverSessionMessageReply({
        credentials, sessionId: input.sessionId, requestSessionId: input.sessionId,
        requestLocalId: input.requestId, formattedToolAnswerLocalId: input.localId,
        recipient: { kind: 'execution_run', runId: run.runId },
        message: input.text, displayText: readableQuestionAnswer(row.arguments, answer.answers, answer.answerDetails),
        outcome: 'answer', mode: row.questionV1?.mode ?? 'wait',
        actionRequestAttributionV1,
        ...sender.delivery,
        ...(input.exactSessionMaterial ? { exactSessionMaterial: input.exactSessionMaterial } : {}),
        ...(input.targetMachineId ? { targetMachineId: input.targetMachineId } : {}),
        ...(input.machineAdmissionTransport ? { machineAdmissionTransport: input.machineAdmissionTransport } : {}),
        ...(input.signal ? { signal: input.signal } : {}),
    }));
    if (!result.ok && result.admissionResult?.status === 'accepted') {
        return { status: 'outcomeUnknown', localId: input.localId, code: 'session_input_action_execution_failed' };
    }
    return result.admissionResult ?? { status: 'outcomeUnknown', localId: input.localId, code: 'session_input_action_execution_failed' };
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
    const deliver = async (target: z.infer<typeof QuestionResponseTarget>, delivery: Pick<ReplyDelivery,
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
        const answer = readCompletedQuestionAnswer(row);
        const sender = readQuestionAnswerSender(row);
        if (!question.success || !answer || !sender) return false;
        const { answers, answerDetails, consentOutcome } = answer;
        const displayText = readableQuestionAnswer(row.arguments, answers, answerDetails);
        const route = routeQuestion(dispatch.requestId, row, row.questionReplyByOccurrence === true);
        const reportsOccurrence = route.recipient ? null : WorkerDirectionOccurrenceV1Schema.safeParse({
            kind: 'question_answer', requestId: dispatch.requestId, turnId: row.turnId, createdAt: row.createdAt,
        });
        return deliver(target.data, {
            requestLocalId: dispatch.requestId, mode: question.data.mode, outcome: 'answer',
            ...route,
            message: JSON.stringify({ requestId: dispatch.requestId, question: row.arguments,
                context: question.data, answers,
                ...(consentOutcome ? { answerConsentOutcome: consentOutcome } : {}),
                ...(reportsOccurrence?.success ? { reportsOccurrence: reportsOccurrence.data } : {}),
                ...(answerDetails ? { answerDetails } : {}) }),
            ...(displayText ? { displayText } : {}),
            ...sender.delivery,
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
