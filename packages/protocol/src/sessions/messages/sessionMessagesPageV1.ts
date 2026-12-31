import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { ReactionFactV1Schema } from '../../expressions/reactionsV1.js';
import { knownValues } from '../../features/payload/capabilities/knownValues.js';
import { createAnswerReadSchema, defineStoredReadProjection } from '../../json/storedReadSchema.js';
import { MessageActionReferenceV1Schema } from './messageActionReferenceV1.js';
import { SessionMessageAccountActorV1Schema } from './sessionMessageAccountActorV1.js';
import { SessionInputAdmissionReceiptV1Schema, sessionInputAdmissionReceiptAnswer } from './sessionInputAdmission.js';
import { SessionMessageAttentionImpactSchema } from './transcriptRawRecordV1.js';
import { SessionMessageDeliveryResolutionV1Schema, SessionMessageNotDeliveredV1Schema } from './sessionMessageDeliveryResolutionV1.js';
import { type SessionMessageRole } from './sessionMessageRole.js';
import { SessionMessageToolOutputAvailabilitySchema, SessionStoredMessageContentSchema, SessionStoredTranscriptRowV1Schema, SessionTranscriptPageCursorV1Schema, StrictSessionStoredMessageContentEnvelopeSchema } from './sessionStoredMessageContent.js';
import { SessionTranscriptObservationProvenanceV1Schema, SessionTranscriptSurfaceItemReferenceInputV1Schema } from './transcriptObservationV1.js';
import { FollowDeliveryProjectionV1Schema } from '../follow/sessionFollowDeliveryProjectionV1.js';
import {
  ExternalShareableActorV1Schema,
  ExternalShareableTranscriptSnapshotV1Schema,
} from './sessionExternalShareableTranscriptV1.js';

/**
 * The runner's check before it hands an input to the Agent: `?include=claimedInput` also finds an input it has
 * claimed where the Home keeps no message row. That answer has no place in the conversation; its `seq` is 0.
 */
export const SESSION_MESSAGE_CLAIMED_INPUT_QUERY_V1 = 'claimedInput' as const;

/** Reply recovery's owner-only exact read can also find the retained Pending original without a transcript position. */
export const SESSION_MESSAGE_RETAINED_INPUT_QUERY_V1 = 'retainedInput' as const;

const reactions = lazyZodSchema(() => z.array(ReactionFactV1Schema));

/** Additive reader projection; unknown presentation fields are dropped, never trusted. */
export const SessionMessageV1Schema = lazyZodSchema(() => z.object({
  ...SessionStoredTranscriptRowV1Schema.shape,
  attentionImpact: z.optional(SessionMessageAttentionImpactSchema),
  reactions: z.optional(reactions),
  toolOutputAvailability: z.optional(SessionMessageToolOutputAvailabilitySchema),
  toolOutputPart: z.optional(StrictSessionStoredMessageContentEnvelopeSchema),
  sourceCreatedAt: z.optional(z.number().check(z.int(), z.minimum(0))),
  sourceUpdatedAt: z.optional(z.number().check(z.int(), z.minimum(0))),
  transcriptObservationProvenance: z.optional(SessionTranscriptObservationProvenanceV1Schema),
  surfaceItemReference: z.optional(z.nullable(SessionTranscriptSurfaceItemReferenceInputV1Schema)),
  deliveryResolution: z.optional(SessionMessageDeliveryResolutionV1Schema),
  reactionWithdrawn: z.optional(z.literal(true)),
  notDelivered: z.optional(SessionMessageNotDeliveredV1Schema),
  pendingOwnsTranscript: z.optional(z.literal(true)),
  followDeliveryProjection: z.optional(FollowDeliveryProjectionV1Schema),
  messageActionReference: z.optional(MessageActionReferenceV1Schema),
  accountActor: z.optional(z.nullable(SessionMessageAccountActorV1Schema)),
  inputAdmissionReceipt: z.optional(SessionInputAdmissionReceiptV1Schema),
}));
export type SessionMessageV1 = z.infer<typeof SessionMessageV1Schema>;

/** Home can show a stored message even when this version cannot admit its input. */
export const SessionMessagePageRowV1Schema = lazyZodSchema(() => z.extend(SessionMessageV1Schema, {
  // An unfamiliar reaction can be omitted from a page without losing the transcript row.
  reactions: defineStoredReadProjection(z.optional(reactions),
    () => z.optional(knownValues(createAnswerReadSchema(ReactionFactV1Schema)))),
  inputAdmissionReceipt: z.pipe(z.optional(z.unknown()), z.transform((receipt) => {
    if (receipt === undefined) return undefined;
    const parsed = sessionInputAdmissionReceiptAnswer.safeParse(receipt);
    // Keep an unreadable receipt for the input handler to refuse.
    return parsed.success ? parsed.data : receipt;
  })),
}));
export type SessionMessagePageRowV1 = z.infer<typeof SessionMessagePageRowV1Schema>;
/** Current main-session activity facts captured with this transcript page. */
export const SessionMessagePageActivityV1Schema = lazyZodSchema(() => z.object({
  pendingCount: z.number().check(z.int(), z.minimum(0)),
  pendingBlockedCount: z.number().check(z.int(), z.minimum(0)),
  pendingBlockedNoEffectCount: z.number().check(z.int(), z.minimum(0)),
  pendingPermissionRequestCount: z.number().check(z.int(), z.minimum(0)),
  pendingUserActionRequestCount: z.number().check(z.int(), z.minimum(0)),
  latestTurnStatus: z.nullable(z.string()),
}));
export type SessionMessagePageActivityV1 = z.infer<typeof SessionMessagePageActivityV1Schema>;
// SessionMessage.seq is a Prisma Int on all supported databases.
export const SessionMessageSelectionSeqV1Schema = lazyZodSchema(() =>
  z.number().check(z.int(), z.minimum(0), z.maximum(2_147_483_647)));
export const SESSION_MESSAGE_NOT_FOUND_ERROR = 'session_message_not_found';
export const SessionMessageSelectionAbsentV1Schema = lazyZodSchema(() =>
  z.strictObject({ error: z.literal(SESSION_MESSAGE_NOT_FOUND_ERROR) }));

export const SessionMessagesPageV1Schema = lazyZodSchema(() => z.object({
  activity: z.optional(SessionMessagePageActivityV1Schema),
  selectedMessageSeq: z.optional(SessionMessageSelectionSeqV1Schema),
  messages: z.array(SessionMessagePageRowV1Schema),
  ...SessionTranscriptPageCursorV1Schema.shape,
  nextAfterSeq: z.optional(z.nullable(z.number().check(z.int(), z.minimum(0), z.maximum(Number.MAX_SAFE_INTEGER)))),
}));
export type SessionMessagesPageV1 = z.infer<typeof SessionMessagesPageV1Schema>;
export { SESSION_MESSAGES_PAGE_SIZE } from './sessionStoredMessageContent.js';
// An external publication row may be an opaque cursor witness. Invalid content
// and coarse actors are omitted; Account identity never crosses this projection.
export const SessionExternalShareableMessagesPageV1Schema = lazyZodSchema(() => z.extend(z.omit(SessionMessagesPageV1Schema, { activity: true, selectedMessageSeq: true }), {
  messages: z.array(z.extend(z.omit(SessionMessageV1Schema, { content: true, reactions: true, reactionWithdrawn: true, notDelivered: true, accountActor: true, inputAdmissionReceipt: true, followDeliveryProjection: true, pendingOwnsTranscript: true, toolOutputAvailability: true, toolOutputPart: true }), {
    content: z.pipe(z.optional(z.unknown()), z.transform((input) => {
      const parsed = SessionStoredMessageContentSchema.safeParse(input);
      return parsed.success ? parsed.data : undefined;
    })),
    externalShareableActor: z.pipe(z.optional(z.unknown()), z.transform((input) => {
      const parsed = ExternalShareableActorV1Schema.safeParse(input);
      return parsed.success ? parsed.data : undefined;
    })),
  })),
  publicationBlocked: z.optional(z.boolean()),
  externalShareableSnapshot: z.optional(ExternalShareableTranscriptSnapshotV1Schema),
}));
export type SessionMessagesPageScope = 'main' | 'sidechain' | 'all';
export type BuildSessionMessagesPathParams = Readonly<{
  sessionId: string; scope: SessionMessagesPageScope; sidechainId?: string | null;
  targetExecutionRunId?: string;
  limit?: number; beforeSeq?: number; afterSeq?: number; messageId?: string; messageSeq?: number; includeToolOutput?: true;
  role?: SessionMessageRole; roles?: readonly SessionMessageRole[]; projection?: 'turns' | 'externalShareableV1' | 'activity';
}>;
function appendFiniteInteger(query: URLSearchParams, key: string, value: number | undefined) {
  if (typeof value === 'number' && Number.isFinite(value)) query.set(key, String(Math.trunc(value)));
}
export function buildSessionMessagesPath(params: BuildSessionMessagesPathParams): string {
  const exact = params.messageId !== undefined || params.messageSeq !== undefined;
  if (params.messageId !== undefined && params.messageSeq !== undefined) {
    throw new Error('Select a message by ID or sequence');
  }
  if (exact && (params.beforeSeq !== undefined || params.afterSeq !== undefined || params.projection !== undefined ||
    (params.messageSeq !== undefined && params.limit !== undefined))) {
    throw new Error('Exact message selection cannot be combined with paging or projection');
  }
  if (params.includeToolOutput && params.projection !== undefined) {
    throw new Error('Tool output cannot be combined with a projection');
  }
  const query = new URLSearchParams({ scope: params.scope });
  if (params.includeToolOutput) query.set('includeToolOutput', 'true');
  if (params.role) query.set('role', params.role);
  if (params.targetExecutionRunId !== undefined) query.set('targetExecutionRunId', params.targetExecutionRunId);
  if (params.roles?.length) query.set('roles', params.roles.join(','));
  if (params.projection) query.set('projection', params.projection);
  if (params.messageId !== undefined) query.set('messageId', params.messageId);
  else if (params.messageSeq !== undefined) query.set('messageSeq', String(SessionMessageSelectionSeqV1Schema.parse(params.messageSeq)));
  else appendFiniteInteger(query, 'limit', params.limit);
  appendFiniteInteger(query, 'beforeSeq', params.beforeSeq);
  appendFiniteInteger(query, 'afterSeq', params.afterSeq);
  const sidechainId = params.sidechainId?.trim();
  if (params.scope === 'sidechain' && sidechainId) query.set('sidechainId', sidechainId);
  return `/v1/sessions/${encodeURIComponent(params.sessionId)}/messages?${query.toString()}`;
}
