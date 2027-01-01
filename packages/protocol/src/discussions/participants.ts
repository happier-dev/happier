import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { createAnswerReadSchema, answerReader, exactAnswerPart } from '../json/storedReadSchema.js';
import { SessionDataKeyEnvelopeBytesV1Schema } from '../sessions/encryption/sessionDataKeyEnvelopes.js';
import { ResourceRecipientKeyEnvelopeInputV1Schema } from '../teams/resourceGrantAccessV1.js';
import { DiscussionAccountIdSchema, DiscussionIdSchema, DiscussionAccountParticipantRefV1Schema,
  DiscussionSessionParticipantRefV1Schema, DiscussionParticipantRefV1Schema } from './references.js';
export { DiscussionAccountParticipantRefV1Schema, DiscussionSessionParticipantRefV1Schema, DiscussionParticipantRefV1Schema,
  DiscussionAddressingV1Schema, DiscussionMessageAddressingV1Schema } from './references.js';
export type { DiscussionAccountParticipantRefV1, DiscussionSessionParticipantRefV1, DiscussionParticipantRefV1,
  DiscussionAddressingV1, DiscussionMessageAddressingV1 } from './references.js';
import { DiscussionAccessGrantsListResponseV1Schema, DiscussionAccessGrantMutationResponseV1Schema } from './access.js';
import { DiscussionModelParticipantDisplayV1Schema, DiscussionParticipantLaunchReservationV1Schema,
  DiscussionReservedParticipantLaunchV1Schema, DiscussionStoredParticipantLaunchV1Schema } from './modelParticipantLaunch.js';
import { AuthoredAgentParticipantSelectionV1Schema } from './executableParticipants.js';
export { DiscussionModelParticipantLaunchV1Schema, projectDiscussionModelParticipantLaunchV1, type DiscussionModelParticipantLaunchV1 } from './modelParticipantLaunch.js';

export const DiscussionRoomReplyPolicyV1Schema = lazyZodSchema(() => z.enum(['when_mentioned', 'every_message']));
export type DiscussionRoomReplyPolicyV1 = z.infer<typeof DiscussionRoomReplyPolicyV1Schema>;

export const DiscussionAnswerPolicyV1Schema = lazyZodSchema(() => z.enum([
  'when_addressed', 'reads_only', 'drafts_for_approval', 'watches_and_speaks_up', ...DiscussionRoomReplyPolicyV1Schema.options,
]));
export type DiscussionAnswerPolicyV1 = z.infer<typeof DiscussionAnswerPolicyV1Schema>;

export function discussionParticipantCanAnswerV1(policy: string): boolean {
  const parsed = DiscussionAnswerPolicyV1Schema.safeParse(policy);
  return parsed.success && parsed.data !== 'reads_only';
}

/** A reply alone addresses this participant under its answer policy. */
export function discussionParticipantCanAnswerReplyV1(policy: string): boolean {
  return policy !== 'when_mentioned' && discussionParticipantCanAnswerV1(policy);
}

export const DiscussionSessionParticipantV1Schema = lazyZodSchema(() => z.strictObject({
  participant: DiscussionSessionParticipantRefV1Schema,
  answerPolicy: DiscussionAnswerPolicyV1Schema,
  /** Only for the Session's own person: their invitation brought this Discussion's key to its computer. */
  hasKey: z.optional(z.literal(true)),
  createdAt: z.number().check(z.int()),
}));
export type DiscussionSessionParticipantV1 = z.infer<typeof DiscussionSessionParticipantV1Schema>;

/** A reserved model slot is not a routable Session until ordinary Session birth binds it. */
export const DiscussionModelParticipantRefV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('model'), participantSlotId: DiscussionIdSchema,
}));
/** A saved Preset or Role for a new participant. The invite resolves it into the slot's launch before it is stored. */
export const DiscussionAgentParticipantTargetV1Schema = lazyZodSchema(() => z.extend(AuthoredAgentParticipantSelectionV1Schema, {
  participantSlotId: DiscussionIdSchema,
}));
export const DiscussionModelParticipantV1Schema = lazyZodSchema(() => z.strictObject({
  participant: DiscussionModelParticipantRefV1Schema,
  // This reservation supplies the executable selection sent to Session Start.
  launch: exactAnswerPart(DiscussionReservedParticipantLaunchV1Schema),
  invitedByAccountId: z.optional(DiscussionAccountIdSchema),
  crewInvitation: z.optional(z.literal(true)),
  sessionId: z.nullable(DiscussionSessionParticipantRefV1Schema.shape.sessionId),
  answerPolicy: DiscussionAnswerPolicyV1Schema,
  createdAt: z.number().check(z.int()),
}));
export type DiscussionModelParticipantV1 = z.infer<typeof DiscussionModelParticipantV1Schema>;
export const DiscussionSharedModelParticipantV1Schema = lazyZodSchema(() =>
  z.extend(z.omit(DiscussionModelParticipantV1Schema, { launch: true }), {
    display: DiscussionModelParticipantDisplayV1Schema,
    launchUnavailable: z.optional(z.literal(true)),
  }));

export const DiscussionStoredModelParticipantV1Schema = lazyZodSchema(() =>
  z.extend(DiscussionModelParticipantV1Schema, { launch: exactAnswerPart(DiscussionStoredParticipantLaunchV1Schema) }));
export type DiscussionStoredModelParticipantV1 = z.infer<typeof DiscussionStoredModelParticipantV1Schema>;
export const DiscussionStoredSharedModelParticipantV1Schema = lazyZodSchema(() =>
  z.extend(DiscussionSharedModelParticipantV1Schema, { sealedName: z.optional(z.string().check(z.minLength(1))) }));

const DiscussionPreparedModelParticipantV1Schema = lazyZodSchema(() =>
  z.extend(DiscussionModelParticipantV1Schema, { launchReservation: z.optional(DiscussionParticipantLaunchReservationV1Schema) }));

export const DiscussionInviteResponseV1Schema = lazyZodSchema(() => z.extend(DiscussionAccessGrantMutationResponseV1Schema, {
  modelParticipant: z.optional(DiscussionStoredModelParticipantV1Schema),
}));
export type DiscussionInviteResponseV1 = z.infer<typeof DiscussionInviteResponseV1Schema>;
export const DiscussionInviteResponseV1Reader = answerReader(DiscussionInviteResponseV1Schema);
export const DiscussionPreparedInviteResponseV1Schema = lazyZodSchema(() =>
  z.extend(DiscussionAccessGrantMutationResponseV1Schema, { modelParticipant: z.optional(DiscussionPreparedModelParticipantV1Schema) }));
export type DiscussionPreparedInviteResponseV1 = z.infer<typeof DiscussionPreparedInviteResponseV1Schema>;

export const DiscussionOwnedSessionV1Schema = lazyZodSchema(() => z.strictObject({
  discussionId: DiscussionIdSchema, participantSlotId: DiscussionIdSchema,
  sessionId: DiscussionSessionParticipantRefV1Schema.shape.sessionId,
}));
export type DiscussionOwnedSessionV1 = z.infer<typeof DiscussionOwnedSessionV1Schema>;
export const DiscussionRemoveParticipantResponseV1Schema = lazyZodSchema(() => z.extend(DiscussionAccessGrantMutationResponseV1Schema, {
  ownedSession: z.optional(DiscussionOwnedSessionV1Schema),
}));
export const DiscussionRemoveParticipantResponseV1AnswerSchema: typeof DiscussionRemoveParticipantResponseV1Schema =
  createAnswerReadSchema(DiscussionRemoveParticipantResponseV1Schema);
export type DiscussionRemoveParticipantResponseV1 = z.infer<typeof DiscussionRemoveParticipantResponseV1Schema>;

export const DiscussionParticipantsProjectionQueryV1Schema = lazyZodSchema(() => z.object({
  inviters: z.optional(z.literal('1')),
}));

export function bindDiscussionParticipantInvitersPathV1(path: string): string {
  return `${path}?inviters=1`;
}

export const DISCUSSION_AUDIENCE_ACCEPT_V1 = 'application/vnd.happier.discussion-audience.v1+json';
export const DISCUSSION_REVIEWED_AUDIENCE_HEADER_V1 = 'x-happier-reviewed-discussion-audience';
export const DiscussionReviewedAudienceV1Schema = lazyZodSchema(() => z.string().check(z.minLength(1)));
export const DiscussionAudiencePreviewV1Schema = lazyZodSchema(() => z.strictObject({
  reviewedAudience: z.nullable(DiscussionReviewedAudienceV1Schema),
  matchesReviewedAudience: z.optional(z.boolean()),
  homeReadable: z.boolean(),
  namedReaders: z.array(z.strictObject({ accountId: z.string(), name: z.string() })),
  hasUnnamedReaders: z.boolean(),
  includesFutureTeamMembers: z.boolean(),
  publicReviewReplies: z.optional(z.enum(['author_and_owner', 'everyone'])),
}));
export const DiscussionAudiencePreviewV1AnswerSchema: typeof DiscussionAudiencePreviewV1Schema =
  createAnswerReadSchema(DiscussionAudiencePreviewV1Schema);
export type DiscussionAudiencePreviewV1 = z.infer<typeof DiscussionAudiencePreviewV1Schema>;

export const DiscussionParticipantsListResponseV1Schema = lazyZodSchema(() => z.extend(DiscussionAccessGrantsListResponseV1Schema, {
  audiencePreview: z.optional(DiscussionAudiencePreviewV1Schema),
  participants: z.array(z.union([
    DiscussionSessionParticipantV1Schema, DiscussionModelParticipantV1Schema, DiscussionSharedModelParticipantV1Schema,
  ])),
}));
export type DiscussionParticipantsListResponseV1 = z.infer<typeof DiscussionParticipantsListResponseV1Schema>;

export const DiscussionStoredParticipantsListResponseV1Schema = lazyZodSchema(() =>
  z.extend(DiscussionParticipantsListResponseV1Schema, { participants: z.array(z.union([
    DiscussionSessionParticipantV1Schema, DiscussionStoredModelParticipantV1Schema, DiscussionStoredSharedModelParticipantV1Schema,
  ])) }));
export const DiscussionStoredParticipantsListResponseV1AnswerSchema: typeof DiscussionStoredParticipantsListResponseV1Schema =
  createAnswerReadSchema(DiscussionStoredParticipantsListResponseV1Schema);
export type DiscussionStoredParticipantsListResponseV1 = z.infer<typeof DiscussionStoredParticipantsListResponseV1Schema>;

export const DiscussionInitialSessionParticipantV1Schema = lazyZodSchema(() => z.extend(DiscussionSessionParticipantRefV1Schema, {
  answerPolicy: z.optional(DiscussionRoomReplyPolicyV1Schema),
}));
export const DiscussionInitialParticipantsV1Schema = lazyZodSchema(() => z.array(z.union([
  DiscussionAccountParticipantRefV1Schema, DiscussionInitialSessionParticipantV1Schema,
])).check(
  z.refine(participants => new Set(participants.map(participant => participant.kind === 'account'
    ? `account:${participant.accountId}` : `session:${participant.sessionId}`)).size === participants.length,
    { message: 'Discussion invitations must be deduplicated' }),
));
export type DiscussionInitialParticipantV1 = z.infer<typeof DiscussionInitialParticipantsV1Schema>[number];

/** Second-opinion reviewers have their separate executable selection; this audience list is people only. */
export const DiscussionInitialAccountParticipantsV1Schema = lazyZodSchema(() => z.array(DiscussionAccountParticipantRefV1Schema).check(
  z.refine(participants => new Set(participants.map(participant => participant.accountId)).size === participants.length,
    { message: 'Discussion invitations must be deduplicated' }),
));

/** Invitation selects a subject; runtime custody and disclosure are server-owned. */
export const DiscussionInviteRequestV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ participant: DiscussionAccountParticipantRefV1Schema }),
  z.strictObject({ participant: DiscussionSessionParticipantRefV1Schema, answerPolicy: z.optional(DiscussionAnswerPolicyV1Schema) }),
  z.strictObject({ participant: z.extend(DiscussionModelParticipantRefV1Schema, { launch: DiscussionReservedParticipantLaunchV1Schema }),
    answerPolicy: z.optional(DiscussionAnswerPolicyV1Schema) }),
]));
export type DiscussionInviteRequestV1 = z.infer<typeof DiscussionInviteRequestV1Schema>;

/**
 * An encrypted Discussion's key for a Session that runs on another person's computer. The Session's own person seals it to
 * that computer and that Session, so the Home keeps what it can't open. The Home adds the Session and Discussion ids it is for.
 */
export const DiscussionSessionKeyV1Schema = lazyZodSchema(() => z.strictObject({
  machineId: z.string().check(z.minLength(1)),
  installationId: z.string().check(z.minLength(1)),
  sealedContent: z.string().check(z.minLength(1)),
}));
export type DiscussionSessionKeyV1 = z.infer<typeof DiscussionSessionKeyV1Schema>;

export const DiscussionStoredInviteRequestV1Schema = lazyZodSchema(() => z.union([
  DiscussionInviteRequestV1Schema.def.options[0],
  z.extend(DiscussionInviteRequestV1Schema.def.options[1], { sessionKey: z.optional(DiscussionSessionKeyV1Schema) }),
  z.extend(DiscussionInviteRequestV1Schema.def.options[2], {
    participant: z.extend(DiscussionModelParticipantRefV1Schema, { launch: DiscussionStoredParticipantLaunchV1Schema }),
  }),
]));
export type DiscussionStoredInviteRequestV1 = z.infer<typeof DiscussionStoredInviteRequestV1Schema>;

export const DiscussionRemoveParticipantRequestV1Schema = lazyZodSchema(() => z.strictObject({
  participant: z.union([DiscussionParticipantRefV1Schema, DiscussionModelParticipantRefV1Schema]),
}));
export type DiscussionRemoveParticipantRequestV1 = z.infer<typeof DiscussionRemoveParticipantRequestV1Schema>;

/** A speaking policy never invites a missing participant or selects a human grant. */
export const DiscussionParticipantPolicySetRequestV1Schema = lazyZodSchema(() => z.strictObject({
  participant: z.union([DiscussionSessionParticipantRefV1Schema, DiscussionModelParticipantRefV1Schema]),
  answerPolicy: DiscussionAnswerPolicyV1Schema,
}));
export type DiscussionParticipantPolicySetRequestV1 = z.infer<typeof DiscussionParticipantPolicySetRequestV1Schema>;

export const DiscussionOwnerTransferRequestV1Schema = lazyZodSchema(() => z.strictObject({
  accountId: DiscussionAccountIdSchema,
  e2ee: z.nullable(z.strictObject({
    expectedDataEncryptionKey: SessionDataKeyEnvelopeBytesV1Schema,
    outgoingOwnerEnvelope: ResourceRecipientKeyEnvelopeInputV1Schema,
  })),
}));
export type DiscussionOwnerTransferRequestV1 = z.infer<typeof DiscussionOwnerTransferRequestV1Schema>;

export const DiscussionParticipantRouteParamsV1Schema = lazyZodSchema(() => z.strictObject({
  discussionId: DiscussionIdSchema,
}));
