import { createAnswerReadSchema, exactAnswerPart } from '../json/storedReadSchema.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { StrictSessionStoredMessageContentEnvelopeSchema } from '../sessions/messages/sessionStoredMessageContent.js';
import { PendingLocalIdSchema } from '../sessions/pending/pendingLocalId.js';
import { z } from '../zodRuntimePolicy.js';
import { PackAssetExpressionRefV1Schema, packAssetKey } from './expressionRefV1.js';

export const DISCUSSION_MESSAGE_REACTIONS_PATH = '/v1/discussions/:discussionId/messages/:messageId/reactions';
export const SESSION_MESSAGE_REACTIONS_PATH = '/v1/sessions/:sessionId/messages/:messageId/reactions';

export function buildDiscussionMessageReactionsPathV1(discussionId: string, messageId: string): string {
  return DISCUSSION_MESSAGE_REACTIONS_PATH.replace(':discussionId', encodeURIComponent(discussionId))
    .replace(':messageId', encodeURIComponent(messageId));
}

export function buildSessionMessageReactionsPathV1(sessionId: string, messageId: string): string {
  return SESSION_MESSAGE_REACTIONS_PATH.replace(':sessionId', encodeURIComponent(sessionId))
    .replace(':messageId', encodeURIComponent(messageId));
}

export const ReactionTargetKindV1Schema = z.enum(['discussion_message', 'session_message']);
export type ReactionTargetKindV1 = z.infer<typeof ReactionTargetKindV1Schema>;

export const MessageReactionV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('unicode'), emoji: z.string().check(z.regex(
    /^(?:[\p{Emoji_Presentation}\p{Extended_Pictographic}][\uFE0E\uFE0F]?\p{Emoji_Modifier}?(?:\u200D[\p{Emoji_Presentation}\p{Extended_Pictographic}][\uFE0E\uFE0F]?\p{Emoji_Modifier}?)*|\p{Regional_Indicator}{2}|[#*0-9]\uFE0F?\u20E3|\u{1F3F4}[\u{E0061}-\u{E007A}]+\u{E007F})(?![\s\S])/u,
  )) }),
  PackAssetExpressionRefV1Schema,
]));
export type MessageReactionV1 = Readonly<z.infer<typeof MessageReactionV1Schema>>;

export function messageReactionKey(reaction: MessageReactionV1): string {
  return reaction.kind === 'unicode'
    ? `unicode:${reaction.emoji}`
    : `pack_asset:${packAssetKey(reaction)}`;
}

export const MessageReactionEqualityTokenV1Schema = z.string().check(z.length(43), z.regex(/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/u));

/** Plaintext intent for the present-user Action. The content owner seals it before transport. */
export const MessageReactionChangeV1Schema = lazyZodSchema(() => z.discriminatedUnion('operation', [
  z.strictObject({ operation: z.literal('add'), reaction: MessageReactionV1Schema }),
  z.strictObject({ operation: z.literal('remove'), equalityToken: MessageReactionEqualityTokenV1Schema }),
  z.strictObject({ operation: z.literal('replace'), reaction: MessageReactionV1Schema, replacesEqualityToken: MessageReactionEqualityTokenV1Schema }),
]));
export type MessageReactionChangeV1 = z.infer<typeof MessageReactionChangeV1Schema>;

export const SessionMessageReactionChangeV1Schema = lazyZodSchema(() => {
  const [add, remove, replace] = MessageReactionChangeV1Schema.def.options;
  return z.discriminatedUnion('operation', [add, z.extend(remove, { wakeLocalId: z.optional(PendingLocalIdSchema) }), replace]);
});
export type SessionMessageReactionChangeV1 = z.infer<typeof SessionMessageReactionChangeV1Schema>;

export const MessageReactionPayloadV1Schema = lazyZodSchema(() => z.discriminatedUnion('t', [
  StrictSessionStoredMessageContentEnvelopeSchema.def.options[0],
  z.strictObject({ t: z.literal('plain'), v: MessageReactionV1Schema }),
]));
export type MessageReactionPayloadV1 = z.infer<typeof MessageReactionPayloadV1Schema>;

const id = z.string().check(z.minLength(1));
export const ReactionFactV1Schema = lazyZodSchema(() => z.strictObject({
  targetKind: ReactionTargetKindV1Schema,
  targetId: id,
  actorId: id,
  equalityToken: MessageReactionEqualityTokenV1Schema,
  encryptedPayload: MessageReactionPayloadV1Schema,
}));
export type ReactionFactV1 = Readonly<z.infer<typeof ReactionFactV1Schema>>;

const guestReactionAttribution = { guest: z.optional(z.literal(true)) };
export const DiscussionReactionFactV1Schema = lazyZodSchema(() => z.extend(ReactionFactV1Schema, guestReactionAttribution));
export type DiscussionReactionFactV1 = z.infer<typeof DiscussionReactionFactV1Schema>;

export const OpenedMessageReactionV1Schema = lazyZodSchema(() => z.strictObject({
  actorId: id,
  equalityToken: MessageReactionEqualityTokenV1Schema,
  reaction: MessageReactionV1Schema,
}));
export type OpenedMessageReactionV1 = z.infer<typeof OpenedMessageReactionV1Schema>;
export const OpenedDiscussionMessageReactionV1Schema = lazyZodSchema(() => z.extend(OpenedMessageReactionV1Schema, guestReactionAttribution));
export type OpenedDiscussionMessageReactionV1 = z.infer<typeof OpenedDiscussionMessageReactionV1Schema>;

export const MessageReactionMutationV1Schema = lazyZodSchema(() => z.discriminatedUnion('operation', [
  z.strictObject({
    operation: z.literal('add'),
    equalityToken: MessageReactionEqualityTokenV1Schema,
    encryptedPayload: MessageReactionPayloadV1Schema,
    replacesEqualityToken: z.optional(MessageReactionEqualityTokenV1Schema),
    wake: z.optional(StrictSessionStoredMessageContentEnvelopeSchema),
  }),
  z.strictObject({ operation: z.literal('remove'), equalityToken: MessageReactionEqualityTokenV1Schema }),
]));
export type MessageReactionMutationV1 = z.infer<typeof MessageReactionMutationV1Schema>;

export const SessionMessageReactionMutationV1Schema = lazyZodSchema(() => {
  const [add, remove] = MessageReactionMutationV1Schema.def.options;
  return z.discriminatedUnion('operation', [add, z.extend(remove, { wakeLocalId: z.optional(PendingLocalIdSchema) })]);
});
export type SessionMessageReactionMutationV1 = z.infer<typeof SessionMessageReactionMutationV1Schema>;

export const MessageReactionMutationResponseV1Schema = lazyZodSchema(() => z.strictObject({
  facts: z.array(ReactionFactV1Schema),
  wakeStatus: z.optional(z.enum(['fact_only', 'queued', 'removed', 'already_delivered', 'delivery_unknown'])),
}));
const reactionAnswerFact = lazyZodSchema(() => {
  const [encrypted, plain] = MessageReactionPayloadV1Schema.def.options;
  return z.extend(ReactionFactV1Schema, {
    encryptedPayload: z.discriminatedUnion('t', [exactAnswerPart(encrypted), plain]),
  });
});

export const MessageReactionMutationResponseV1AnswerSchema: typeof MessageReactionMutationResponseV1Schema =
  createAnswerReadSchema(lazyZodSchema(() => z.extend(MessageReactionMutationResponseV1Schema, {
    facts: z.array(reactionAnswerFact),
  })));
export type MessageReactionMutationResponseV1 = z.infer<typeof MessageReactionMutationResponseV1Schema>;

export const DiscussionMessageReactionMutationResponseV1Schema = lazyZodSchema(() => z.strictObject({
  facts: z.array(DiscussionReactionFactV1Schema),
}));
export const DiscussionMessageReactionMutationResponseV1AnswerSchema: typeof DiscussionMessageReactionMutationResponseV1Schema =
  createAnswerReadSchema(lazyZodSchema(() => z.extend(DiscussionMessageReactionMutationResponseV1Schema, {
    facts: z.array(z.extend(reactionAnswerFact, guestReactionAttribution)),
  })));

/** Opened Session facts returned to the person whose Action settled the write. */
export const SessionMessageReactionActionResultV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('succeeded'),
  value: z.array(OpenedMessageReactionV1Schema),
  wakeStatus: MessageReactionMutationResponseV1Schema.shape.wakeStatus,
}));
