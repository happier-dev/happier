import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { SessionMessageRefV1Schema } from '../sessions/messages/sessionMessageRefV1.js';
import { DocPassageRefV1Schema } from '../artifacts/artifactCollaborationV1.js';
import { AuthoredExecutableParticipantSelectionV1Schema } from './executableParticipants.js';
import { DiscussionIdSchema, DiscussionSessionParticipantRefV1Schema } from './references.js';
import { DiscussionInitialAccountParticipantsV1Schema } from './participants.js';
import { DiscussionDocPassageReplyTargetV1Schema } from './replyTargets.js';
import { DiscussionErrorResponseV1Schema } from './api.js';
import { actionInputRefinementMessage } from '../actions/executor/actionInputValidation.js';

export const DISCUSSION_SECOND_OPINION_PREVIEW_HTTP_PATH_V1 = '/v1/discussions/second-opinion/preview';

const SessionSourceV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('session'), message: SessionMessageRefV1Schema,
}));
export const DiscussionSecondOpinionSourceV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  SessionSourceV1Schema,
  z.strictObject({ kind: z.literal('doc_passage'), passage: DocPassageRefV1Schema }),
]));
export type DiscussionSecondOpinionSourceV1 = z.infer<typeof DiscussionSecondOpinionSourceV1Schema>;

/** Preview carries only routing identity, never the passage quote or the question. */
export const DiscussionSecondOpinionPreviewSourceV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  SessionSourceV1Schema, DiscussionDocPassageReplyTargetV1Schema,
]));
export type DiscussionSecondOpinionPreviewSourceV1 = z.infer<typeof DiscussionSecondOpinionPreviewSourceV1Schema>;

export const DiscussionSecondOpinionReviewerV1Schema = lazyZodSchema(() => z.strictObject({
  selection: AuthoredExecutableParticipantSelectionV1Schema,
  participantSlotId: z.optional(DiscussionIdSchema),
}).check(z.refine(value => value.selection.kind === 'session' || value.participantSlotId !== undefined,
  actionInputRefinementMessage('A reviewer that starts a new Session needs participantSlotId: an id you make up. Keep it when you repeat the call',
    ['participantSlotId']))));
export type DiscussionSecondOpinionReviewerV1 = z.infer<typeof DiscussionSecondOpinionReviewerV1Schema>;

export const DiscussionSecondOpinionPreviewInputV1Schema = lazyZodSchema(() => z.strictObject({
  source: DiscussionSecondOpinionPreviewSourceV1Schema,
  reviewers: z.array(DiscussionSecondOpinionReviewerV1Schema),
  participants: z.optional(DiscussionInitialAccountParticipantsV1Schema),
  publisherSessionId: z.optional(DiscussionSessionParticipantRefV1Schema.shape.sessionId),
}));
export type DiscussionSecondOpinionPreviewInputV1 = z.infer<typeof DiscussionSecondOpinionPreviewInputV1Schema>;

export const DiscussionSecondOpinionDisclosureV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ ok: z.literal(true) }),
  z.strictObject({ ok: z.literal(false), reason: z.enum(['unavailable', 'same_session', 'configurer_not_allowed',
    'destination_runtime_not_allowed', 'destination_audience_broader', 'destination_public']) }),
]));
export const DiscussionSecondOpinionPreviewV1Schema = lazyZodSchema(() => z.strictObject({
  source: DiscussionSecondOpinionPreviewSourceV1Schema,
  sourceAudienceAccountIds: z.array(DiscussionIdSchema),
  sourceContentReady: z.boolean(),
  discussionAudienceAccountIds: z.array(DiscussionIdSchema),
  additionalDiscussionAccountIds: z.optional(z.array(DiscussionIdSchema)),
  missingDiscussionSourceAccountIds: z.array(DiscussionIdSchema),
  discussionDisclosure: DiscussionSecondOpinionDisclosureV1Schema,
  canGrantSource: z.boolean(),
  /** The person's App starts these reviewers after the Agent's Ask is approved. */
  requesterAppStartsReviewers: z.optional(z.literal(true)),
  publisher: z.optional(z.strictObject({
    sessionId: DiscussionSessionParticipantRefV1Schema.shape.sessionId,
    answerPolicy: z.literal('when_addressed'),
    audienceAccountIds: z.array(DiscussionIdSchema),
    disclosure: DiscussionSecondOpinionDisclosureV1Schema,
  })),
  reviewers: z.array(z.strictObject({
    selection: AuthoredExecutableParticipantSelectionV1Schema,
    /** Always `read`. Apps and daemons released with the strict field refuse an answer without it. */
    sourceAccess: z.enum(['read', 'quote_only']),
    participantSlotId: z.optional(DiscussionIdSchema),
    runtimeAccountId: z.nullable(DiscussionIdSchema),
    audienceAccountIds: z.array(DiscussionIdSchema),
    missingSourceAccountIds: z.array(DiscussionIdSchema),
    canGrantSource: z.boolean(),
    disclosure: DiscussionSecondOpinionDisclosureV1Schema,
  })),
}));
export type DiscussionSecondOpinionPreviewV1 = z.infer<typeof DiscussionSecondOpinionPreviewV1Schema>;

/** Only an explicit read grant can repair a missing source audience, never another admission refusal. */
export function isDiscussionSecondOpinionSourceGrantRepairableV1(audience: Readonly<{
  disclosure: Readonly<{ ok: true }> | Readonly<{ ok: false; reason: string }>;
  missingSourceAccountIds: readonly string[];
  canGrantSource: boolean;
}> | null): boolean {
  return audience !== null && audience.canGrantSource
    && audience.missingSourceAccountIds.length > 0
    && (audience.disclosure.ok || audience.disclosure.reason === 'destination_audience_broader');
}

/** Only a new reviewer's computer gets this reason: it is another person's, and this Account is encrypted. */
export function isDiscussionReviewerOnForeignMachineRefusedV1(reviewer: Readonly<{
  selection: Readonly<{ kind: DiscussionSecondOpinionReviewerV1['selection']['kind'] }>;
  disclosure: DiscussionSecondOpinionPreviewV1['discussionDisclosure'];
}>): boolean {
  return reviewer.selection.kind !== 'session' && !reviewer.disclosure.ok
    && reviewer.disclosure.reason === 'destination_runtime_not_allowed';
}

/** Shared by the preview's Ask gate and execution. This plans real grants; it never commits them. */
export function resolveDiscussionSecondOpinionSourceGrantsV1(
  preview: DiscussionSecondOpinionPreviewV1,
  ownerApprovedPublication = false,
):
  | Readonly<{ ok: true; accountIds: string[]; publishWithoutSession?: true }>
  | Readonly<{ ok: false; errorCode: 'encryption_material_unavailable' | 'discussion_access_forbidden' }> {
  if (!preview.sourceContentReady) return { ok: false, errorCode: 'encryption_material_unavailable' };
  let publishWithoutSession = false;
  if (preview.publisher) {
    const discussionAudience = new Set(preview.discussionAudienceAccountIds);
    if (!preview.publisher.disclosure.ok) return { ok: false, errorCode: 'discussion_access_forbidden' };
    if (!preview.publisher.audienceAccountIds.every(accountId => discussionAudience.has(accountId))) {
      if (!ownerApprovedPublication) return { ok: false, errorCode: 'discussion_access_forbidden' };
      publishWithoutSession = true;
    }
  }
  const audiences = [{ disclosure: preview.discussionDisclosure,
    missingSourceAccountIds: preview.missingDiscussionSourceAccountIds, canGrantSource: preview.canGrantSource }, ...preview.reviewers];
  for (const audience of audiences) {
    if ((!audience.disclosure.ok || audience.missingSourceAccountIds.length > 0)
      && !isDiscussionSecondOpinionSourceGrantRepairableV1(audience)) {
      return { ok: false, errorCode: 'discussion_access_forbidden' };
    }
  }
  return { ok: true, accountIds: [...new Set(audiences.flatMap(audience => audience.missingSourceAccountIds))],
    ...(publishWithoutSession ? { publishWithoutSession: true as const } : {}) };
}
export const DiscussionSecondOpinionPreviewResponseV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ ok: z.literal(true), value: DiscussionSecondOpinionPreviewV1Schema }),
  z.strictObject({ ok: z.literal(false), ...DiscussionErrorResponseV1Schema.shape }),
]));
export const DiscussionSecondOpinionPreviewResponseV1AnswerSchema: typeof DiscussionSecondOpinionPreviewResponseV1Schema =
  createAnswerReadSchema(DiscussionSecondOpinionPreviewResponseV1Schema);
export type DiscussionSecondOpinionPreviewResponseV1 = z.infer<typeof DiscussionSecondOpinionPreviewResponseV1Schema>;
