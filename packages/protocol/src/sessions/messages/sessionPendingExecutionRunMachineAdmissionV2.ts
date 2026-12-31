import { lazyZodSchema } from '../../lazyZodSchema.js';
import { answerReader } from '../../json/storedReadSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { UsageWriteTimingBoundsV1Schema } from '../../usage/usageTimingV1.js';

import { ParticipantExecutionRunRecipientRoutingIdentityV1Schema } from '../../messages/structured/participantMessageV1.js';
import { asProtocolZod } from '../../plugins/actions/internalProtocolZodAdapter.js';
import { SessionIdSchema, SidechainIdSchema } from '../idsV1.js';
import { PendingLocalIdSchema } from '../pending/pendingLocalId.js';
import { PendingMessageRequestedActionV1Schema, PendingRequestedActionV1Schema } from '../pending/pendingRequestedActionV1.js';
import { PendingProviderActionSchema } from '../pending/pendingProviderAction.js';
import { AcceptedPendingSettlementResponseV1Schema } from '../pending/acceptedPendingSettlementV1.js';
import { SessionPendingEnqueueByMachineFieldsV1, refineSessionPendingMachineEqualityEvidenceV1 } from './sessionPendingMachineAdmissionV1.js';
import { SESSION_PENDING_AUTOMATED_INPUT_FIELDS_V1, SessionInputEnqueueResultV1Schema, SessionInputAdmissionReceiptV1Schema } from './sessionInputAdmission.js';
import { SessionMessageRoleSchema } from './sessionMessageRole.js';
import { SessionRuntimeIssueV1Schema } from '../control/runtimeIssueV1.js';
import { PendingDeliveryBlockedReasonSchema } from './pendingDeliveryBlockedReason.js';
import { StrictSessionStoredMessageContentEnvelopeSchema } from './sessionStoredMessageContent.js';
import { SessionMessageAcceptedDeliveryContentV1Schema, SessionMessageAcceptedTurnV1Schema } from './sessionMessageDeliveryResolutionV1.js';
import { SessionMessageReplyAdmissionV1Schema } from './sessionMessageReplyV1.js';

/** Account input has no authority to supply host-derived equality evidence. */
export const SessionExecutionRunPendingEnqueueRequestV1Schema = lazyZodSchema(() => z.strictObject({
  ...SESSION_PENDING_AUTOMATED_INPUT_FIELDS_V1,
  v: z.literal(1),
  localId: PendingLocalIdSchema,
  // Without an explicit target, Home admits input on the Session's committed computer.
  targetMachineId: z.optional(z.string().check(z.trim(), z.minLength(1), z.maxLength(256))),
  content: StrictSessionStoredMessageContentEnvelopeSchema,
  usageTimingV1: UsageWriteTimingBoundsV1Schema,
  messageRole: z.optional(z.unknown()),
  requestedAction: z.optional(PendingMessageRequestedActionV1Schema),
  reply: z.optional(SessionMessageReplyAdmissionV1Schema),
}));
export type SessionExecutionRunPendingEnqueueRequestV1 = z.infer<typeof SessionExecutionRunPendingEnqueueRequestV1Schema>;

export const SESSION_PENDING_EXECUTION_RUN_ENQUEUE_BY_MACHINE_EVENT_V2 =
  'session-pending-execution-run-enqueue-by-machine-v2' as const;
export const SESSION_PENDING_EXECUTION_RUN_MATERIALIZE_NEXT_EVENT_V2 =
  'session-pending-execution-run-materialize-next-v2' as const;
export const SESSION_PENDING_EXECUTION_RUN_ACCEPTED_EVENT_V2 =
  'session-pending-execution-run-delivery-accepted-v2' as const;
export const SESSION_PENDING_EXECUTION_RUN_BLOCK_EVENT_V2 =
  'session-pending-execution-run-delivery-block-v2' as const;

export const SessionPendingExecutionRunEnqueueByMachineRequestV2Schema = lazyZodSchema(() => z.strictObject({
  ...SessionPendingEnqueueByMachineFieldsV1,
  v: z.literal(2),
  recipient: ParticipantExecutionRunRecipientRoutingIdentityV1Schema,
  content: StrictSessionStoredMessageContentEnvelopeSchema,
}).check(z.superRefine(refineSessionPendingMachineEqualityEvidenceV1)));
export type SessionPendingExecutionRunEnqueueByMachineRequestV2 = z.infer<typeof SessionPendingExecutionRunEnqueueByMachineRequestV2Schema>;
export const SessionPendingExecutionRunEnqueueByMachineResponseV2Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(2),
  result: SessionInputEnqueueResultV1Schema,
}));
export type SessionPendingExecutionRunEnqueueByMachineResponseV2 = z.infer<typeof SessionPendingExecutionRunEnqueueByMachineResponseV2Schema>;

const executionRunTargetFields = {
  v: z.literal(2),
  sessionId: asProtocolZod(SessionIdSchema),
  recipient: ParticipantExecutionRunRecipientRoutingIdentityV1Schema,
  sidechainId: SidechainIdSchema,
};
export const SessionPendingExecutionRunMaterializeNextRequestV2Schema = lazyZodSchema(() => z.strictObject({
  ...executionRunTargetFields,
  deliveryTiming: z.enum(['after_foreground_ready', 'after_runtime_idle']),
  foregroundState: z.enum(['ready', 'active_steerable', 'active_unsteerable']),
  /** Run publisher carries the waiting inputs Home observed before it started this turn. */
  waitingSendNowLocalIds: z.optional(z.array(PendingLocalIdSchema)),
  togetherWithLocalId: z.optional(PendingLocalIdSchema),
}));
export type SessionPendingExecutionRunMaterializeNextRequestV2 = z.infer<typeof SessionPendingExecutionRunMaterializeNextRequestV2Schema>;

export const SessionPendingExecutionRunAcceptedRequestV2Schema = lazyZodSchema(() => z.strictObject({
  ...executionRunTargetFields,
  localId: PendingLocalIdSchema,
  acceptedDelivery: z.optional(SessionMessageAcceptedDeliveryContentV1Schema),
  /** Added delivery component only; settlement merges with retained whole-message timing. */
  usageTimingV1: UsageWriteTimingBoundsV1Schema,
  acceptedTurn: z.optional(SessionMessageAcceptedTurnV1Schema),
}));
export type SessionPendingExecutionRunAcceptedRequestV2 = z.infer<typeof SessionPendingExecutionRunAcceptedRequestV2Schema>;

const targetEchoFields = {
  v: z.literal(2),
  recipient: ParticipantExecutionRunRecipientRoutingIdentityV1Schema,
  sidechainId: SidechainIdSchema,
};
const pendingCounts = {
  pendingCount: z.number().check(z.int(), z.nonnegative()),
  pendingBlockedCount: z.number().check(z.int(), z.nonnegative()),
  pendingVersion: z.number().check(z.int(), z.nonnegative()),
};
const providerDeliveryState = z.strictObject({ mode: z.literal('provider'), unresolved: z.boolean() });
const materializedMessageFields = {
  id: z.nullable(z.string().check(z.minLength(1))),
  seq: z.nullable(z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER))),
  localId: PendingLocalIdSchema,
  messageRole: z.optional(SessionMessageRoleSchema),
  content: StrictSessionStoredMessageContentEnvelopeSchema,
  requestedAction: PendingRequestedActionV1Schema,
  providerAction: PendingProviderActionSchema,
  createdAt: z.number().check(z.int(), z.nonnegative()),
  updatedAt: z.number().check(z.int(), z.nonnegative()),
};

const materializeNextResponse = <Receipt extends z.ZodMiniType>(receipt: Receipt) => z.union([
  z.strictObject({
    ...targetEchoFields, ...pendingCounts,
    ok: z.literal(true), didMaterialize: z.literal(true), didWrite: z.boolean(),
    authorAccountId: z.nullable(z.string().check(z.minLength(1))),
    message: z.strictObject({ ...materializedMessageFields, inputAdmissionReceipt: z.optional(receipt) }),
    waitingSendNowLocalIds: z.optional(z.array(PendingLocalIdSchema)),
    deliveryState: providerDeliveryState,
  }),
  z.strictObject({
    ...targetEchoFields, ...pendingCounts,
    ok: z.literal(true), didMaterialize: z.literal(false),
    authorAccountId: z.nullable(z.string().check(z.minLength(1))),
    localId: z.optional(PendingLocalIdSchema),
    deferredReason: z.optional(z.enum(['waiting_for_foreground_turn', 'waiting_for_runtime_activity', 'runtime_activity_unknown', 'waiting_for_predecessor', 'steering_unavailable'])),
    deliveryState: providerDeliveryState,
  }),
  z.strictObject({
    v: z.literal(2), ok: z.literal(false),
    error: z.enum(['session-not-found', 'forbidden', 'invalid-params', 'transcript-conflict', 'internal', 'session_input_target_update_required']),
  }),
  z.strictObject({
    v: z.literal(2), ok: z.literal(false), error: z.literal('transaction-unavailable'),
    retryAfterMs: z.number().check(z.int(), z.nonnegative()),
  }),
]);
export const SessionPendingExecutionRunMaterializeNextResponseV2Schema = lazyZodSchema(() =>
  materializeNextResponse(z.nullable(SessionInputAdmissionReceiptV1Schema)).check(z.superRefine((value, context) => {
  if (!value.ok || !value.didMaterialize) return;
  const receipt = value.message.inputAdmissionReceipt;
  if (!materializedExecutionRunAuthorMatchesReceipt(value.authorAccountId, receipt)) {
    context.addIssue({ code: 'custom', path: ['authorAccountId'], message: 'Input author must agree with the authenticated admission receipt' });
  }
})));
export type SessionPendingExecutionRunMaterializeNextResponseV2 = z.infer<typeof SessionPendingExecutionRunMaterializeNextResponseV2Schema>;

// The Pending reader must retain the claim identity even when it cannot read the receipt.
export const sessionPendingExecutionRunMaterializeNextAnswer = answerReader(
  lazyZodSchema(() => materializeNextResponse(z.unknown())),
);

export function materializedExecutionRunAuthorMatchesReceipt(
  authorAccountId: string | null,
  receipt: z.infer<typeof SessionInputAdmissionReceiptV1Schema> | null | undefined,
): boolean {
  return receipt?.issuer !== 'authenticatedAccount' || receipt.actorAccountId === authorAccountId;
}

/** Reuses the established settlement outcome without widening its V1 envelope. */
export const SessionPendingExecutionRunAcceptedResponseV2Schema = lazyZodSchema(() => z.strictObject({
  ...targetEchoFields,
  result: AcceptedPendingSettlementResponseV1Schema,
}));
export type SessionPendingExecutionRunAcceptedResponseV2 = z.infer<typeof SessionPendingExecutionRunAcceptedResponseV2Schema>;

const pendingBlockRecipient = lazyZodSchema(() => z.discriminatedUnion('kind', [
  ParticipantExecutionRunRecipientRoutingIdentityV1Schema,
  z.strictObject({ kind: z.literal('foreground') }),
]));

/** The current publisher supplies registry evidence; the existing Pending lifecycle owns the transition. */
export const SessionPendingExecutionRunBlockRequestV2Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(2),
  sessionId: asProtocolZod(SessionIdSchema),
  recipient: pendingBlockRecipient,
  localId: PendingLocalIdSchema,
  reason: z.union([PendingDeliveryBlockedReasonSchema, z.literal('preparation_pending')]),
  claimUpdatedAt: z.optional(z.number().check(z.int(), z.nonnegative())),
  runtimeIssueV1: z.optional(SessionRuntimeIssueV1Schema),
}).check(z.refine(request => request.reason === 'preparation_pending'
  ? request.claimUpdatedAt !== undefined && request.runtimeIssueV1 === undefined
  : request.recipient.kind === 'execution_run' && request.claimUpdatedAt === undefined)));
export type SessionPendingExecutionRunBlockRequestV2 = z.infer<typeof SessionPendingExecutionRunBlockRequestV2Schema>;
export const SessionPendingExecutionRunBlockResponseV2Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(2),
  recipient: pendingBlockRecipient,
  localId: PendingLocalIdSchema,
  result: z.union([
    z.strictObject({ ok: z.literal(true), didUpdate: z.boolean(), ...pendingCounts }),
    z.strictObject({ ok: z.literal(false), error: z.enum(['session-not-found', 'forbidden', 'invalid-params', 'not-found', 'delivery-settlement-conflict', 'internal']) }),
  ]),
}));
export type SessionPendingExecutionRunBlockResponseV2 = z.infer<typeof SessionPendingExecutionRunBlockResponseV2Schema>;
