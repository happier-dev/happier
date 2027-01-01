import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { SessionAnswerConsentSentenceV1Schema } from '../context/sessionInstructionsV1.js';
import { ActionPluginTargetApprovalScopeV1Schema } from '../../actions/actionSettings.js';
import { QualifiedPluginActionIdSchema } from '../../plugins/actions/qualifiedActionId.js';
import { defineStoredReadProjection } from '../../json/storedReadSchema.js';
import { InteractionTransientAuthorQuestionV1Schema, InteractionTransientAuthorRequestV1Schema, InteractionTransientQuestionsAuthorRequestV1Schema } from '../../plugins/interactions/transientV1.js';
import { EnvVarRequirementSchema } from '../../profiles/environmentVariables.js';
import { TaskResourceAddressV1Schema } from '../../todos/taskResourceAddressV1.js';
// Keep this cyclic export live under Metro's named-import snapshot transform.
import * as sessionPermissions from './v1.js';

const NonemptyText = z.string().check(z.trim(), z.minLength(1));

/** Form facts paired by position with the question fields already in the Agent's tool row. */
export const TranscriptQuestionFormV1Schema = lazyZodSchema(() => z.array(z.strictObject({
    allowCustom: z.boolean(),
    required: z.boolean(),
    multiple: z.boolean(),
})));
export type TranscriptQuestionFormV1 = z.infer<typeof TranscriptQuestionFormV1Schema>;

const AnswerConsentProposalFields = {
    sentence: SessionAnswerConsentSentenceV1Schema,
    actionRef: QualifiedPluginActionIdSchema,
};

export const SessionAnswerConsentProposalInputV1Schema = lazyZodSchema(() => z.strictObject({
    ...AnswerConsentProposalFields,
    bindingId: z.optional(NonemptyText),
    replyToLocalId: z.optional(NonemptyText),
}));
export type SessionAnswerConsentProposalInputV1 = z.infer<typeof SessionAnswerConsentProposalInputV1Schema>;

export const SessionAnswerConsentProposalV1Schema = lazyZodSchema(() => z.strictObject({
    ...AnswerConsentProposalFields,
    accountName: z.nullable(NonemptyText),
    ownerName: z.nullable(NonemptyText),
    people: z.nullable(NonemptyText),
    scope: ActionPluginTargetApprovalScopeV1Schema,
}));
export type SessionAnswerConsentProposalV1 = z.infer<typeof SessionAnswerConsentProposalV1Schema>;

/** The one ordinary message that gave this question away; the giver's own client makes the id before giving and posts it afterwards. */
export const SessionQuestionHandoverMessageV1Schema = lazyZodSchema(() => z.strictObject({
    localId: NonemptyText,
    /** The Discussion the message goes to; absent for an ordinary Session message. */
    discussionId: z.optional(NonemptyText),
}));
export type SessionQuestionHandoverMessageV1 = z.infer<typeof SessionQuestionHandoverMessageV1Schema>;

export type SessionQuestionHandoverTargetV1 = Readonly<{
    serverId: string;
    sessionId: string;
    requestId: string;
    turnId?: string;
    requestCreatedAt: number;
    handoverLocalId: string;
}>;

export function readSessionQuestionHandoverTargetV1(params: Readonly<Record<string, unknown>>): SessionQuestionHandoverTargetV1 | null {
    const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';
    const serverId = text(params.serverId);
    const sessionId = text(params.id);
    const requestId = text(params.requestId);
    const turnId = text(params.turnId) || undefined;
    const createdAt = text(params.requestCreatedAt);
    const message = SessionQuestionHandoverMessageV1Schema.safeParse({ localId: text(params.handoverLocalId) });
    if (!serverId || !sessionId || !requestId || !createdAt || !message.success) return null;
    const requestCreatedAt = Number(createdAt);
    if (!Number.isSafeInteger(requestCreatedAt) || requestCreatedAt < 0) return null;
    return { serverId, sessionId, requestId, turnId, requestCreatedAt, handoverLocalId: message.data.localId };
}

const SessionQuestionHandoverV1Schema = lazyZodSchema(() => z.strictObject({
    ...SessionQuestionHandoverMessageV1Schema.shape,
    byAccountId: sessionPermissions.SessionPermissionAccountIdV1Schema,
}));

/** Whom a person may give a question to; the recorded giver comes from the authenticated caller. */
export const SessionQuestionHandoverRecipientV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('person'), accountId: sessionPermissions.SessionPermissionAccountIdV1Schema }),
    z.strictObject({ kind: z.literal('session'), sessionId: NonemptyText }),
]));
export type SessionQuestionHandoverRecipientV1 = z.infer<typeof SessionQuestionHandoverRecipientV1Schema>;

export const SessionQuestionHandlerV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('person'), accountId: z.optional(sessionPermissions.SessionPermissionAccountIdV1Schema),
        handover: z.optional(SessionQuestionHandoverV1Schema), retiredHandoverLocalId: z.optional(NonemptyText) }),
    z.strictObject({ kind: z.literal('session'), sessionId: NonemptyText, handover: z.optional(SessionQuestionHandoverV1Schema) }),
    z.strictObject({
        kind: z.literal('automation'),
        accountId: z.optional(sessionPermissions.SessionPermissionAccountIdV1Schema),
        workflowRunId: z.optional(NonemptyText),
        automationId: z.optional(NonemptyText),
    }),
]));
export type SessionQuestionHandlerV1 = z.infer<typeof SessionQuestionHandlerV1Schema>;

export function readSessionQuestionHandoverV1(handler: SessionQuestionHandlerV1 | undefined):
    z.infer<typeof SessionQuestionHandoverV1Schema> | undefined {
    return handler?.kind === 'person' || handler?.kind === 'session' ? handler.handover : undefined;
}

/** The message the new giving replaces, including the last one a person took back. */
export function readSessionQuestionHandoverPredecessorV1(handler: SessionQuestionHandlerV1 | undefined): string | undefined {
    return readSessionQuestionHandoverV1(handler)?.localId ?? (handler?.kind === 'person' ? handler.retiredHandoverLocalId : undefined);
}

/** A manager holds a question through Follow. A question given away goes by its own message. */
export function isSessionQuestionManagerHandlerV1(handler: SessionQuestionHandlerV1 | undefined):
    handler is Extract<SessionQuestionHandlerV1, { kind: 'session' }> & { handover?: undefined } {
    return handler?.kind === 'session' && !handler.handover;
}

export const SessionQuestionKindV1Schema = lazyZodSchema(() => z.enum([
    'wording', 'pictures', 'money', 'customer_message',
]));
export type SessionQuestionKindV1 = z.infer<typeof SessionQuestionKindV1Schema>;

export const SessionAnswerConsentOutcomeV1Schema = lazyZodSchema(() => z.enum(['allowed', 'keep_asking']));
export type SessionAnswerConsentOutcomeV1 = z.infer<typeof SessionAnswerConsentOutcomeV1Schema>;

export const SessionQuestionDelegationFactsV1Schema = lazyZodSchema(() => z.strictObject({
    lasting: z.boolean(),
    questionKind: z.catch(z.optional(SessionQuestionKindV1Schema), undefined),
}));

export type SessionQuestionDelegationFactsV1 = z.infer<typeof SessionQuestionDelegationFactsV1Schema>;

export const SessionQuestionContextV1Schema = lazyZodSchema(() => z.strictObject({
    lasting: z.boolean(),
    mode: z.enum(['wait', 'continue']),
    assumption: z.optional(NonemptyText),
    /** The agent's own recommendation, shown with the question; it never answers it. */
    recommendation: z.optional(NonemptyText),
    proposal: z.optional(SessionAnswerConsentProposalV1Schema),
    type: z.optional(z.enum(['decision', 'blocked'])),
    reason: z.optional(NonemptyText),
}).check(z.superRefine((value, context) => {
    if (value.mode === 'continue' && !value.assumption) {
        context.addIssue({ code: 'custom', path: ['assumption'], message: 'Continue requires an assumption.' });
    }
})));
export type SessionQuestionContextV1 = z.infer<typeof SessionQuestionContextV1Schema>;

export const AgentQuestionAnswerRefusalV1Schema = lazyZodSchema(() => z.enum([
    'permission_requires_person', 'question_secret', 'question_lasting', 'question_kind_unknown', 'question_money', 'question_customer_message',
]));
export type AgentQuestionAnswerRefusalV1 = z.infer<typeof AgentQuestionAnswerRefusalV1Schema>;

/** The hard boundaries shared by automatic answers and an explicit handover to an agent. */
export function readAgentQuestionAnswerRefusalV1(request: Readonly<{
    kind: 'permission' | 'user_action';
    isSecret?: boolean;
    questionKind?: SessionQuestionKindV1;
    questionV1?: Pick<SessionQuestionContextV1, 'lasting'>;
}>): AgentQuestionAnswerRefusalV1 | undefined {
    if (request.kind === 'permission') return 'permission_requires_person';
    if (request.isSecret) return 'question_secret';
    if (request.questionV1?.lasting) return 'question_lasting';
    if (!request.questionV1) return 'question_kind_unknown';
    switch (request.questionKind) {
        case 'wording':
        case 'pictures':
            return undefined;
        case 'money':
            return 'question_money';
        case 'customer_message':
            return 'question_customer_message';
        default:
            return 'question_kind_unknown';
    }
}
// Routing and question identity remain closed beneath permissive stored reads.
defineStoredReadProjection(SessionQuestionHandlerV1Schema, () => SessionQuestionHandlerV1Schema);
defineStoredReadProjection(SessionQuestionContextV1Schema, () => SessionQuestionContextV1Schema);

/** The choice where the person gives the asking Session's Project the secret for one variable. The value never travels with the question. */
export const QuestionProjectSecretV1Schema = lazyZodSchema(() => z.strictObject({
    name: EnvVarRequirementSchema.shape.name,
    choiceId: NonemptyText,
}));
export type QuestionProjectSecretV1 = z.infer<typeof QuestionProjectSecretV1Schema>;

export const SessionNeedsYouRaiseInputV1Schema = lazyZodSchema(() => {
    const raiseFields = {
        sessionId: z.optional(NonemptyText),
        mode: z.enum(['wait', 'continue']),
        type: z.enum(['decision', 'blocked']),
        questionKind: z.optional(SessionQuestionKindV1Schema),
        assumption: z.optional(NonemptyText),
        recommendation: z.optional(NonemptyText),
        lasting: z.optional(z.boolean()),
        reason: z.optional(NonemptyText),
        title: InteractionTransientQuestionsAuthorRequestV1Schema.shape.title,
        /** The Task the question is about. Without an owner it is a Task of the Account the Session works for. */
        task: z.optional(z.extend(TaskResourceAddressV1Schema, { ownerAccountId: z.optional(TaskResourceAddressV1Schema.shape.ownerAccountId) })),
        projectSecret: z.optional(QuestionProjectSecretV1Schema),
    };
    return z.union([
        z.strictObject({
            ...raiseFields,
            proposal: z.optional(SessionAnswerConsentProposalInputV1Schema),
            questions: InteractionTransientQuestionsAuthorRequestV1Schema.shape.questions,
        }),
        z.strictObject({
            ...raiseFields,
            proposal: SessionAnswerConsentProposalInputV1Schema,
            questions: z._default(z.array(InteractionTransientAuthorQuestionV1Schema).check(z.maxLength(0)), []),
        }),
        z.strictObject({ sessionId: z.optional(NonemptyText), requestId: NonemptyText, withdraw: NonemptyText }),
    ]).check(z.superRefine((value, context) => {
        if ('withdraw' in value) return;
        if (value.questions.length > 0) {
            const form = InteractionTransientAuthorRequestV1Schema.safeParse({ kind: 'questions', title: value.title, questions: value.questions });
            if (!form.success) for (const issue of form.error.issues) context.addIssue({ ...issue });
        }
        if (value.mode === 'continue' && !value.assumption) {
            context.addIssue({ code: 'custom', path: ['assumption'], message: 'Continue requires an assumption.' });
        }
        if (value.projectSecret) {
            const [question, ...others] = value.questions;
            // No field a value could be typed into, always another way to answer, and no kind an Agent may answer.
            if (question?.type !== 'singleChoice' || others.length > 0 || question.choices.length < 2
                || question.allowCustom || question.allowNote || question.isSecret || value.questionKind
                || !question.choices.some(choice => choice.id === value.projectSecret?.choiceId)) {
                context.addIssue({ code: 'custom', path: ['projectSecret'],
                    message: 'Ask for a Project secret with one singleChoice question of at least two choices, one of them choiceId, without allowCustom, allowNote, isSecret or questionKind.' });
            }
        }
    }));
});
export type SessionNeedsYouRaiseInputV1 = z.infer<typeof SessionNeedsYouRaiseInputV1Schema>;

export const SessionNeedsYouRaiseOutputV1Schema = lazyZodSchema(() => z.union([
    z.strictObject({ ok: z.literal(true), requestId: NonemptyText, mode: z.enum(['wait', 'continue']) }),
    z.strictObject({ ok: z.literal(true), requestId: NonemptyText, withdrawn: z.literal(true) }),
]));
export type SessionNeedsYouRaiseOutputV1 = z.infer<typeof SessionNeedsYouRaiseOutputV1Schema>;
