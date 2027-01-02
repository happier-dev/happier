import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { StructuredQuestionAnswerDetailsV1Schema, StructuredQuestionAnswersV1Schema, type StructuredQuestionAnswerDetailsV1, type StructuredQuestionAnswersV1 } from '../../tools/structuredQuestionAnswersV1.js';

import { SessionAnswerConsentOutcomeV1Schema, type SessionAnswerConsentOutcomeV1, SessionQuestionHandoverMessageV1Schema, SessionQuestionHandoverRecipientV1Schema } from './questionV1.js';
import { NativePermissionChoiceAnswerV1Schema, SessionPermissionRespondPayloadV1Schema,
  type SessionPermissionRespondActionDecisionV1 } from './nativeChoicesV1.js';
export * from './nativeChoicesV1.js';

export const DECLINED_PLAN_OPENING = 'The person decided against this plan.';
/** Opens the person's changed plan. Alone, it tells the other readers that the plan was changed, without the words. */
export const CHANGED_PLAN_OPENING = 'The person changed your plan.';

/** A denied plan with feedback is a revision unless the answer explicitly ends the plan. */
export function isNativePlanRevisionFeedback(words?: string | null): boolean {
  return Boolean(words?.trim() && !words.startsWith(DECLINED_PLAN_OPENING));
}

const NonemptyAttributionId = z.string().check(z.trim(), z.minLength(1));

export const SessionPermissionAutomationAttributionV1Schema = lazyZodSchema(() => z.strictObject({
  workflowRunId: z.optional(NonemptyAttributionId),
  workflowDefinitionId: z.optional(NonemptyAttributionId),
  automationId: z.optional(NonemptyAttributionId),
  triggerId: z.optional(NonemptyAttributionId),
}));
export type SessionPermissionAutomationAttributionV1 = z.infer<typeof SessionPermissionAutomationAttributionV1Schema>;

const requestCreatedAt = z.number();
/** The displayed creation time selects an occurrence within the request and turn. */
export const SessionQuestionRequestCreatedAtSchema = requestCreatedAt;

/** The giving a sender saw: `localId` of the message that gave the question away. Another one than it holds now is refused. */
const handoverLocalId = z.string().check(z.trim(), z.minLength(1));
export const SessionQuestionHandoverChangeV1Schema = lazyZodSchema(() => z.strictObject({
  to: SessionQuestionHandoverRecipientV1Schema,
  message: SessionQuestionHandoverMessageV1Schema,
}));
export type SessionQuestionHandoverChangeV1 = z.infer<typeof SessionQuestionHandoverChangeV1Schema>;

/** The result of the App's ordinary creation call, returned on the open Session request. */
export const SessionMemberStartResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('started'), sessionId: NonemptyAttributionId }),
  z.strictObject({ status: z.literal('refused'), errorCode: NonemptyAttributionId }),
]));
export type SessionMemberStartResultV1 = z.infer<typeof SessionMemberStartResultV1Schema>;

const common = {
  ...SessionPermissionRespondPayloadV1Schema.shape,
  id: z.string(), turnId: z.optional(z.string()), requestCreatedAt: z.optional(requestCreatedAt),
  handoverLocalId: z.optional(handoverLocalId),
  memberStartResult: z.optional(SessionMemberStartResultV1Schema),
  answers: z.optional(StructuredQuestionAnswersV1Schema),
  answerDetails: z.optional(StructuredQuestionAnswerDetailsV1Schema),
  nativeChoice: z.optional(NativePermissionChoiceAnswerV1Schema),
  automationAttribution: z.optional(SessionPermissionAutomationAttributionV1Schema),
};
/** Closed mutation carrier; approval authority remains with admission and the runtime. */
export const SessionPermissionRespondRpcParamsV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ ...common, approved: z.literal(true) }),
  z.strictObject({ ...common, approved: z.literal(false) }),
  z.strictObject({ ...common, approved: z.optional(z.never()), memberStartResult: z.optional(z.never()), nativeChoice: NativePermissionChoiceAnswerV1Schema }),
]));
export type SessionPermissionRespondRpcParamsV1 = z.infer<typeof SessionPermissionRespondRpcParamsV1Schema>;

/** Passing a question changes its handler without answering or granting permission. */
export const SessionUserActionPassUpRpcParamsV1Schema = lazyZodSchema(() => z.strictObject({
  id: z.string().check(z.trim(), z.minLength(1)),
  disposition: z.literal('pass_up'),
  handoverLocalId: z.optional(handoverLocalId),
  reason: z.optional(z.string().check(z.trim(), z.minLength(1))),
}));
export type SessionUserActionPassUpRpcParamsV1 = z.infer<typeof SessionUserActionPassUpRpcParamsV1Schema>;

const exactQuestionOccurrence = {
  id: z.string().check(z.trim(), z.minLength(1)),
  turnId: z.optional(z.string()),
  requestCreatedAt,
};
/** A present person gives the waiting question away or takes it back; neither answers it. */
export const SessionUserActionHandoverRpcParamsV1Schema = lazyZodSchema(() => z.discriminatedUnion('disposition', [
  z.strictObject({ ...exactQuestionOccurrence, disposition: z.literal('hand_over'),
    handover: SessionQuestionHandoverChangeV1Schema, handoverLocalId: z.optional(handoverLocalId) }),
  z.strictObject({ ...exactQuestionOccurrence, disposition: z.literal('take_back'), handoverLocalId }),
]));
export type SessionUserActionHandoverRpcParamsV1 = z.infer<typeof SessionUserActionHandoverRpcParamsV1Schema>;

export const SessionUserActionLaterRpcParamsV1Schema = lazyZodSchema(() => z.strictObject({
  ...exactQuestionOccurrence, disposition: z.literal('later'),
}));
export type SessionUserActionLaterRpcParamsV1 = z.infer<typeof SessionUserActionLaterRpcParamsV1Schema>;
export type SessionUserActionDispositionRpcParamsV1 = SessionUserActionPassUpRpcParamsV1
  | SessionUserActionHandoverRpcParamsV1 | SessionUserActionLaterRpcParamsV1;
export type SessionUserActionDispositionV1 = SessionUserActionDispositionRpcParamsV1['disposition'];

const SessionAnswerConsentResponseRpcParamsV1Schema = lazyZodSchema(() => z.strictObject({
  ...exactQuestionOccurrence,
  approved: z.literal(true),
  answerConsentOutcome: SessionAnswerConsentOutcomeV1Schema,
  answers: z.optional(z.never()),
  answerDetails: z.optional(z.never()),
  answeringClientCategory: SessionPermissionRespondPayloadV1Schema.shape.answeringClientCategory,
}));

export function buildSessionAnswerConsentResponseRpcParamsV1(input: Readonly<{
  id: string; turnId?: string; requestCreatedAt?: number; answerConsentOutcome: SessionAnswerConsentOutcomeV1;
}>): z.infer<typeof SessionAnswerConsentResponseRpcParamsV1Schema> {
  return SessionAnswerConsentResponseRpcParamsV1Schema.parse({ ...input, approved: true });
}

export const SessionUserActionAnswerRpcParamsV1Schema = lazyZodSchema(() => z.union([
  SessionPermissionRespondRpcParamsV1Schema,
  SessionAnswerConsentResponseRpcParamsV1Schema,
  SessionUserActionPassUpRpcParamsV1Schema,
  SessionUserActionHandoverRpcParamsV1Schema,
  SessionUserActionLaterRpcParamsV1Schema,
]));
export type SessionUserActionAnswerRpcParamsV1 = z.infer<typeof SessionUserActionAnswerRpcParamsV1Schema>;
export type SessionUserActionResponseRpcParamsV1 = SessionPermissionRespondRpcParamsV1;

/** The Action-to-RPC form of a disposition, shared by both first-party hosts. Throws on a malformed one. */
export function buildSessionUserActionDispositionRpcParamsV1(input: Readonly<{
  id: string; disposition: SessionUserActionDispositionV1; reason?: string;
  turnId?: string; requestCreatedAt?: number; handover?: SessionQuestionHandoverChangeV1; handoverLocalId?: string;
}>): SessionUserActionDispositionRpcParamsV1 {
  if (input.disposition === 'later') {
    return SessionUserActionLaterRpcParamsV1Schema.parse({ id: input.id, disposition: input.disposition,
      ...(input.turnId === undefined ? {} : { turnId: input.turnId }), requestCreatedAt: input.requestCreatedAt });
  }
  const held = input.handoverLocalId === undefined ? {} : { handoverLocalId: input.handoverLocalId };
  if (input.disposition === 'pass_up') {
    const reason = input.reason?.trim();
    return SessionUserActionPassUpRpcParamsV1Schema.parse({ id: input.id, disposition: input.disposition, ...held, ...(reason ? { reason } : {}) });
  }
  return SessionUserActionHandoverRpcParamsV1Schema.parse({ id: input.id, disposition: input.disposition,
    ...(input.turnId === undefined ? {} : { turnId: input.turnId }), requestCreatedAt: input.requestCreatedAt,
    ...(input.disposition === 'hand_over' ? { handover: input.handover } : {}), ...held });
}

/** Older Session processes require the approval arm when a native choice carries a creation time.
 * The stored native offer decides the effect of this choice; the compatibility bit carries no grant.
 */
export function encodeSessionPermissionResponseV1(
  response: SessionPermissionRespondRpcParamsV1,
): SessionPermissionRespondRpcParamsV1 {
  return response.nativeChoice && response.requestCreatedAt !== undefined && response.approved === undefined
    ? { ...response, approved: false } : response;
}

/** One Action-to-RPC compatibility seam, consumed by both first-party hosts. */
export function buildSessionPermissionRespondRpcParamsV1(input: Readonly<
  Omit<SessionPermissionRespondRpcParamsV1, 'approved' | 'decision' | 'execPolicyAmendment'> & {
    decision?: SessionPermissionRespondActionDecisionV1;
    execPolicyAmendment?: unknown;
  }
>): SessionPermissionRespondRpcParamsV1 {
  if (input.nativeChoice) {
    return encodeSessionPermissionResponseV1(SessionPermissionRespondRpcParamsV1Schema.parse({
      id: input.id, nativeChoice: input.nativeChoice,
      ...(input.turnId === undefined ? {} : { turnId: input.turnId }),
      ...(input.requestCreatedAt === undefined ? {} : { requestCreatedAt: input.requestCreatedAt }),
      ...(input.answeringClientCategory === undefined ? {} : { answeringClientCategory: input.answeringClientCategory }),
      ...(input.automationAttribution === undefined ? {} : { automationAttribution: input.automationAttribution }),
    }));
  }
  const { decision, ...fields } = input;
  if (decision === undefined) throw new Error('permission_decision_required');
  const rpcDecision = decision === 'deny' ? 'denied'
    : decision === 'allow' ? input.execPolicyAmendment ? 'approved_execpolicy_amendment' : undefined
    : decision;
  return SessionPermissionRespondRpcParamsV1Schema.parse({
    ...fields, approved: rpcDecision !== 'denied' && rpcDecision !== 'abort',
    ...(rpcDecision ? { decision: rpcDecision } : {}),
  });
}

/** The Action answer-array to RPC question-map projection, shared by all UI callers. */
export function buildSessionUserActionAnswerMap(input: unknown): StructuredQuestionAnswersV1 {
  const answers = Object.create(null) as Record<string, readonly string[]>;
  if (!Array.isArray(input)) return answers;
  const entries: readonly unknown[] = input;
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object' || !('question' in entry) || !('values' in entry)) continue;
    const question = String(entry.question ?? '');
    if (!question.trim() || !Array.isArray(entry.values)) continue;
    const values: readonly unknown[] = entry.values;
    if (values.every((value): value is string => typeof value === 'string')) answers[question] = [...values];
  }
  return answers;
}

/** Preserve explicit native text/comment fields without joining them into choice values. */
export function buildSessionUserActionAnswerDetails(input: unknown): StructuredQuestionAnswerDetailsV1 {
  const details: Record<string, { freeText?: string; note?: string }> = Object.create(null);
  if (!Array.isArray(input)) return details;
  for (const entry of input) {
    if (!entry || typeof entry !== 'object' || typeof entry.question !== 'string') continue;
    if (typeof entry.freeText !== 'string' && typeof entry.note !== 'string') continue;
    details[entry.question] = {
      ...(typeof entry.freeText === 'string' ? { freeText: entry.freeText } : {}),
      ...(typeof entry.note === 'string' ? { note: entry.note } : {}),
    };
  }
  return StructuredQuestionAnswerDetailsV1Schema.parse(details);
}

/** Project both parts of a typed answer to the existing per-question Action entries. */
export function buildSessionUserActionAnswerItems(
  answers: StructuredQuestionAnswersV1,
  answerDetails?: StructuredQuestionAnswerDetailsV1,
): readonly Readonly<{ question: string; values: readonly string[]; freeText?: string; note?: string }>[] {
  const questionIds = new Set([...Object.keys(answers), ...Object.keys(answerDetails ?? {})]);
  return [...questionIds].map(question => ({ question, values: [...(answers[question] ?? [])], ...answerDetails?.[question] }));
}
