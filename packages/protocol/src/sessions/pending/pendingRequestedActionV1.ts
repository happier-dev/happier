import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { UsageTimingBoundsV1Schema } from '../../usage/usageTimingV1.js';
import { createAnswerReadSchema, createStoredReadSchema, exactAnswerPart } from '../../json/storedReadSchema.js';
import { QualifiedConnectedServiceUsageSourceV4Schema } from '../../connect/qualifiedConnectedAccountProjectionsV4.js';
import { ProviderAccountUsageRecordIdSchema, ProviderAccountUsageHistoryWitnessV1Schema } from '../../connect/providerAccountUsagePrimitives.js';
import { SessionPendingMessageInputV1Schema, SessionPendingWithdrawResultV1Schema } from '../control/pendingWithdrawV1.js';
import { StrictSessionStoredMessageContentEnvelopeSchema } from '../messages/sessionStoredMessageContent.js';
import { RPC_METHODS } from '../../rpc/methods.js';
import { parseSocketRpcAuthorizationContext, type SocketRpcSessionPermissionRespondAuthorizationContext } from '../../rpc/socket.js';
import { AgentQuestionAnswerRefusalV1Schema } from '../permissions/questionV1.js';
import type { PendingProviderAction } from './pendingProviderAction.js';

export const PendingRequestedActionKindV1Schema = lazyZodSchema(() => z.enum([
  'enqueue',
  'steer_if_active',
  'steer_now',
  'send_now',
  'reset_start',
]));

/** Only server-visible identity binds the hold; protected quota dates stay in B, except the one time another person's computer goes by. */
export const PendingResetStartBindingV1Schema = lazyZodSchema(() => z.strictObject({
  source: QualifiedConnectedServiceUsageSourceV4Schema,
  recordId: ProviderAccountUsageRecordIdSchema,
  meterId: z.string().check(z.minLength(1)),
  witness: ProviderAccountUsageHistoryWitnessV1Schema,
  /** Set only for a Session on another person's computer, which goes by this time and opens no reading. */
  resetAtMs: z.optional(z.number().check(z.int(), z.nonnegative())),
}));
export type PendingResetStartBindingV1 = z.infer<typeof PendingResetStartBindingV1Schema>;

const PendingOrdinaryRequestedActionV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1), kind: z.enum(['enqueue', 'steer_if_active', 'steer_now', 'send_now']),
}));
export const PendingMessageRequestedActionV1Schema = lazyZodSchema(() => z.union([
  PendingOrdinaryRequestedActionV1Schema,
  z.strictObject({ v: z.literal(1), kind: z.literal('reset_start'), reset: exactAnswerPart(PendingResetStartBindingV1Schema) }),
  // Recovery changes execution authority and cannot be ignored by a V1 reader.
  z.strictObject({ v: z.literal(2), kind: z.literal('recover_execution_run') }),
]));
export type PendingMessageRequestedActionV1 = z.infer<typeof PendingMessageRequestedActionV1Schema>;

export const PENDING_NATIVE_ANSWER_REQUESTED_ACTION = Object.freeze({ v: 3, kind: 'respond_to_agent' } as const);
export const PendingRequestedActionV1Schema = lazyZodSchema(() => z.union([
  PendingMessageRequestedActionV1Schema,
  z.strictObject({
    v: z.literal(PENDING_NATIVE_ANSWER_REQUESTED_ACTION.v),
    kind: z.literal(PENDING_NATIVE_ANSWER_REQUESTED_ACTION.kind),
  }),
]));
export const PendingRequestedActionV1StoredSchema = createStoredReadSchema(PendingRequestedActionV1Schema);

export const PendingResetStartSetInputV1Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(z.omit(SessionPendingMessageInputV1Schema, { targetExecutionRunId: true }), {
  reset: PendingResetStartBindingV1Schema,
  // Absence binds existing custody; presence admits one new input, already
  // sealed in the Session's canonical Pending envelope, with no ordinary-send state.
  initialInput: z.optional(z.strictObject({ content: StrictSessionStoredMessageContentEnvelopeSchema,
    usageTimingV1: z.optional(z.nullable(UsageTimingBoundsV1Schema)),
    targetMachineId: z.optional(z.string().check(z.trim(), z.minLength(1))) })),
})));
export const PendingResetStartCancelInputV1Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.omit(SessionPendingMessageInputV1Schema, { targetExecutionRunId: true })));
/** Existing-row intent/rearm only; reset holds keep their witnessed admission Action. */
export const SessionPendingActionSetInputV1Schema = lazyZodSchema(() => z.strictObject({
  sessionId: SessionPendingMessageInputV1Schema.shape.sessionId,
  localId: SessionPendingMessageInputV1Schema.shape.localId,
  serverId: SessionPendingMessageInputV1Schema.shape.serverId,
  requestedAction: PendingOrdinaryRequestedActionV1Schema,
  resumeWhenAvailable: z.optional(z.boolean()),
}));
export const SessionPendingActionSetResultV1Schema = lazyZodSchema(() => z.strictObject({
  didUpdate: z.boolean(), requestedAction: PendingRequestedActionV1Schema,
}));
export type SessionPendingActionSetInputV1 = z.infer<typeof SessionPendingActionSetInputV1Schema>;
export type SessionPendingActionSetResultV1 = z.infer<typeof SessionPendingActionSetResultV1Schema>;
export const PendingResetStartSetResultV1Schema = createAnswerReadSchema(SessionPendingActionSetResultV1Schema);
export const PendingResetStartCancelResultV1Schema = lazyZodSchema(() => SessionPendingWithdrawResultV1Schema);
export type PendingResetStartSetInputV1 = z.infer<typeof PendingResetStartSetInputV1Schema>;
export type PendingResetStartCancelInputV1 = z.infer<typeof PendingResetStartCancelInputV1Schema>;
export type PendingResetStartSetResultV1 = z.infer<typeof PendingResetStartSetResultV1Schema>;
export type PendingResetStartCancelResultV1 = z.infer<typeof PendingResetStartCancelResultV1Schema>;

export const SESSION_PENDING_RESET_START_RELEASE_EVENT_V1 = 'session-pending-reset-start-release-v1' as const;
const PendingResetStartRowV1Schema = lazyZodSchema(() => z.strictObject({
  sessionId: PendingResetStartCancelInputV1Schema.shape.sessionId, localId: PendingResetStartCancelInputV1Schema.shape.localId,
}));
/** All a computer learns about a message held in another person's Session there. */
export const TimedPendingResetStartV1Schema = lazyZodSchema(() => z.strictObject({
  ...PendingResetStartRowV1Schema.shape, resetAtMs: z.number().check(z.int(), z.nonnegative()),
}));
export type TimedPendingResetStartV1 = z.infer<typeof TimedPendingResetStartV1Schema>;
/** The computer names the binding of its own person's hold, and only the time of another person's. */
export const PendingResetStartReleaseRequestV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ v: z.literal(1), ...PendingResetStartRowV1Schema.shape, reset: PendingResetStartBindingV1Schema }),
  z.strictObject({ v: z.literal(1), ...TimedPendingResetStartV1Schema.shape }),
]));
export const SESSION_PENDING_TIMED_RESET_STARTS_READ_EVENT_V1 = 'session-pending-timed-reset-starts-read-v1' as const;
export const TimedPendingResetStartsReadRequestV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1), sessionId: z.optional(PendingResetStartRowV1Schema.shape.sessionId),
}));
export const TimedPendingResetStartsReadResponseV1Schema = lazyZodSchema(() => z.discriminatedUnion('ok', [
  z.strictObject({ v: z.literal(1), ok: z.literal(true), starts: z.array(TimedPendingResetStartV1Schema) }),
  z.strictObject({ v: z.literal(1), ok: z.literal(false), reason: z.enum(['invalid_request', 'authority_unavailable', 'internal_error']) }),
]));
export type TimedPendingResetStartsReadRequestV1 = z.infer<typeof TimedPendingResetStartsReadRequestV1Schema>;
export type TimedPendingResetStartsReadResponseV1 = z.infer<typeof TimedPendingResetStartsReadResponseV1Schema>;
export const PendingResetStartReleaseResponseV1Schema = lazyZodSchema(() => z.discriminatedUnion('ok', [
  z.strictObject({ v: z.literal(1), ok: z.literal(true), didUpdate: z.boolean() }),
  z.strictObject({ v: z.literal(1), ok: z.literal(false), reason: z.enum(['invalid_request', 'authority_unavailable', 'action_conflict', 'pending_not_found', 'internal_error']) }),
]));
export type PendingResetStartReleaseRequestV1 = z.infer<typeof PendingResetStartReleaseRequestV1Schema>;
export type PendingResetStartReleaseResponseV1 = z.infer<typeof PendingResetStartReleaseResponseV1Schema>;

export const PendingResetStartsReadInputV1Schema = lazyZodSchema(() => z.strictObject({
  source: QualifiedConnectedServiceUsageSourceV4Schema,
}));
export const PENDING_RESET_START_RECEIVERS_PATH_V1 = '/v2/pending/reset-starts/receivers';
export const PendingResetStartReceiversV1Schema = lazyZodSchema(() => z.strictObject({
  sessionIds: z.array(z.string().check(z.minLength(1))),
}));
export const PENDING_RESET_STARTS_READ_BATCH_PATH = '/v2/pending/reset-starts/read-batch';
export const PendingResetStartsReadBatchInputV1Schema = lazyZodSchema(() => z.strictObject({
  sources: z.array(QualifiedConnectedServiceUsageSourceV4Schema).check(z.minLength(1)),
}));
export const PendingResetStartsReadResultV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  entries: z.array((<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(z.omit(PendingResetStartCancelInputV1Schema, { serverId: true }), {
    reset: PendingResetStartBindingV1Schema,
    authorityCurrent: z.boolean(),
  }))),
  // Optional on the wire so a current reader still accepts an older reset reader.
  // No prompt content is returned by the Account-wide projection.
  unboundEntries: z.optional(z.array((<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(z.omit(PendingResetStartCancelInputV1Schema, { serverId: true }), {
    authorityCurrent: z.boolean(),
  })))),
})));
export type PendingResetStartsReadInputV1 = z.infer<typeof PendingResetStartsReadInputV1Schema>;
export type PendingResetStartsReadResultV1 = z.infer<typeof PendingResetStartsReadResultV1Schema>;

export type PendingRequestedActionKindV1 = z.infer<typeof PendingRequestedActionKindV1Schema>;
export type PendingRequestedActionV1 = z.infer<typeof PendingRequestedActionV1Schema>;

export const PENDING_NATIVE_ANSWER_DAEMON_VERSION = 4;
export const SESSION_PENDING_NATIVE_ANSWER_READ_EVENT_V1 = 'session-pending-native-answer-read-v1';
export const SESSION_PENDING_NATIVE_ANSWER_SETTLE_EVENT_V1 = 'session-pending-native-answer-settle-v1';
export const PENDING_NATIVE_ANSWER_UNSUPPORTED = 'pending_answer_unsupported';

export const PendingNativeAnswerMethodV1Schema = lazyZodSchema(() => z.enum([
  RPC_METHODS.SESSION_PERMISSION_RESPOND,
  RPC_METHODS.SESSION_USER_ACTION_ANSWER,
]));
export const PendingNativeAnswerLocalIdV1Schema = lazyZodSchema(() => z.string().check(z.regex(/^[0-9a-f]{32}$/)));
export const PendingNativeAnswerObservedAgentStateVersionV1Schema = lazyZodSchema(() => z.number().check(z.int(), z.nonnegative()));
const PendingNativeAnswerFrameV1Schema = lazyZodSchema(() => z.strictObject({
  localId: PendingNativeAnswerLocalIdV1Schema,
  method: PendingNativeAnswerMethodV1Schema,
  content: StrictSessionStoredMessageContentEnvelopeSchema,
  authorization: z.unknown(),
}));
export type PendingNativeAnswerV1 = Omit<z.infer<typeof PendingNativeAnswerFrameV1Schema>, 'authorization'> & {
  authorization: SocketRpcSessionPermissionRespondAuthorizationContext;
};
export function readPendingNativeAnswerV1(value: unknown): PendingNativeAnswerV1 | null {
  const frame = PendingNativeAnswerFrameV1Schema.safeParse(value);
  if (!frame.success) return null;
  const authorization = parseSocketRpcAuthorizationContext(frame.data.authorization);
  return authorization?.kind === 'session.permission.respond' ? { ...frame.data, authorization } : null;
}
/** Why a kept answer wasn't given to the Agent: the cause a direct answer to the same request gets. */
export const PendingNativeAnswerRefusalV1Schema = lazyZodSchema(() => z.union([z.enum([
  'permission_request_not_found',
  'permission_response_invalid',
  'native_choice_grant_unavailable',
  'stop_not_offered',
  'question_answer_mismatch',
  'question_handover_taken_back',
  'permission_exceeds_ceiling',
  'policy_denied_field',
]), AgentQuestionAnswerRefusalV1Schema]));
export type PendingNativeAnswerRefusalV1 = z.infer<typeof PendingNativeAnswerRefusalV1Schema>;
export type PendingNativeAnswerOutcomeV1 = 'applied' | PendingNativeAnswerRefusalV1;
export const PendingNativeAnswerReadRequestV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  /** Answers this publisher has read and can't give yet; the Home hands out the next one. An older Home refuses the field. */
  waitingLocalIds: z.optional(z.array(PendingNativeAnswerLocalIdV1Schema)),
}));
export const PendingNativeAnswerSettleRequestV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  localId: PendingNativeAnswerLocalIdV1Schema,
  outcome: z.union([z.literal('applied'), PendingNativeAnswerRefusalV1Schema]),
}));
export type PendingNativeAnswerReadResultV1 =
  | { ok: true; answer: PendingNativeAnswerV1 | null }
  | { ok: false; error: string };
export type PendingNativeAnswerSettleResultV1 =
  | { ok: true }
  | { ok: false; error: string };

export const PENDING_FOREGROUND_STATES = ['ready', 'active_steerable', 'active_unsteerable'] as const;
export type PendingForegroundState = (typeof PENDING_FOREGROUND_STATES)[number];

export function isPendingForegroundState(value: unknown): value is PendingForegroundState {
    return PENDING_FOREGROUND_STATES.some(state => state === value);
}

/** Project an exact provider invocation from the requested action and current foreground. */
export function resolvePendingPriorityInvocation(
  kind: PendingRequestedActionV1['kind'],
  foregroundState: PendingForegroundState,
  ordinaryWaitsForRuntimeIdle: boolean,
): PendingProviderAction | null {
  switch (kind) {
    case 'send_now':
      return foregroundState === 'ready' ? 'send' : 'interrupt_and_send';
    case 'steer_now':
      return foregroundState === 'ready' ? 'send' : 'steer';
    case 'steer_if_active':
      if (foregroundState === 'active_steerable') return 'steer';
      return foregroundState === 'ready' && ordinaryWaitsForRuntimeIdle ? 'send' : null;
    case 'recover_execution_run':
      return foregroundState === 'ready' ? 'send' : null;
    default:
      return null;
  }
}

export const DEFAULT_PENDING_REQUESTED_ACTION_V1 = Object.freeze({
  v: 1,
  kind: 'enqueue',
} satisfies PendingRequestedActionV1);

export class MalformedStoredPendingRequestedActionError extends Error {
  constructor() {
    super('Malformed non-null Pending requested action');
    this.name = 'MalformedStoredPendingRequestedActionError';
  }
}

export function normalizePendingRequestedActionV1(value: unknown, source: 'input' | 'stored' = 'input'): PendingRequestedActionV1 {
  if (value === null || value === undefined) {
    return DEFAULT_PENDING_REQUESTED_ACTION_V1;
  }
  const parsed = (source === 'stored' ? PendingRequestedActionV1StoredSchema : PendingRequestedActionV1Schema).safeParse(value);
  if (!parsed.success) {
    if (source === 'stored') throw new MalformedStoredPendingRequestedActionError();
    throw new Error('Malformed non-null Pending requested action');
  }
  return parsed.data;
}
