import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { defineStoredReadProjection } from '../../json/storedReadSchema.js';
import { InteractionTransientAuthorRequestV1Schema, InteractionTransientQuestionsAuthorRequestV1Schema } from '../../plugins/interactions/transientV1.js';
// Keep this cyclic export live under Metro's named-import snapshot transform.
import * as sessionPermissions from './v1.js';

const NonemptyText = z.string().check(z.trim(), z.minLength(1));

export const SessionQuestionHandlerV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('person'), accountId: z.optional(sessionPermissions.SessionPermissionAccountIdV1Schema) }),
    z.strictObject({ kind: z.literal('session'), sessionId: NonemptyText }),
    z.strictObject({
        kind: z.literal('automation'),
        accountId: z.optional(sessionPermissions.SessionPermissionAccountIdV1Schema),
        workflowRunId: z.optional(NonemptyText),
        automationId: z.optional(NonemptyText),
    }),
]));
export type SessionQuestionHandlerV1 = z.infer<typeof SessionQuestionHandlerV1Schema>;

export const SessionQuestionKindV1Schema = lazyZodSchema(() => z.enum([
    'wording', 'pictures', 'money', 'customer_message',
]));
export type SessionQuestionKindV1 = z.infer<typeof SessionQuestionKindV1Schema>;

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

const RaiseQuestionV1Schema = lazyZodSchema(() => z.strictObject({
    sessionId: z.optional(NonemptyText),
    mode: z.enum(['wait', 'continue']),
    type: z.enum(['decision', 'blocked']),
    questionKind: z.optional(SessionQuestionKindV1Schema),
    assumption: z.optional(NonemptyText),
    recommendation: z.optional(NonemptyText),
    lasting: z.optional(z.boolean()),
    reason: z.optional(NonemptyText),
    title: InteractionTransientQuestionsAuthorRequestV1Schema.shape.title,
    questions: InteractionTransientQuestionsAuthorRequestV1Schema.shape.questions,
}).check(z.superRefine((value, context) => {
    const form = InteractionTransientAuthorRequestV1Schema.safeParse({ kind: 'questions', title: value.title, questions: value.questions });
    if (!form.success) for (const issue of form.error.issues) context.addIssue({ ...issue });
    if (value.mode === 'continue' && !value.assumption) {
        context.addIssue({ code: 'custom', path: ['assumption'], message: 'Continue requires an assumption.' });
    }
})));

export const SessionNeedsYouRaiseInputV1Schema = lazyZodSchema(() => z.union([
    RaiseQuestionV1Schema,
    z.strictObject({ sessionId: z.optional(NonemptyText), requestId: NonemptyText, withdraw: NonemptyText }),
]));
export type SessionNeedsYouRaiseInputV1 = z.infer<typeof SessionNeedsYouRaiseInputV1Schema>;

export const SessionNeedsYouRaiseOutputV1Schema = lazyZodSchema(() => z.union([
    z.strictObject({ ok: z.literal(true), requestId: NonemptyText, mode: z.enum(['wait', 'continue']) }),
    z.strictObject({ ok: z.literal(true), requestId: NonemptyText, withdrawn: z.literal(true) }),
]));
export type SessionNeedsYouRaiseOutputV1 = z.infer<typeof SessionNeedsYouRaiseOutputV1Schema>;
