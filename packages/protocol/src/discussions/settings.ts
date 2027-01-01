import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { createAnswerReadSchema, createStoredReadSchema } from '../json/storedReadSchema.js';
import { AutonomousExchangeStateV1Schema } from '../sessions/messages/autonomousExchangeV1.js';
import { DiscussionModelParticipantRefV1Schema } from './participants.js';
import { DiscussionIdSchema, DiscussionSessionParticipantRefV1Schema } from './references.js';

/** Artifact-anchored and public review discussions have their own recipients. */
export function discussionAllowsDefaultResponderV1(discussion: Readonly<{
  anchorArtifactId: string | null;
  publicReviewArtifactId: string | null;
}>): boolean {
  return discussion.anchorArtifactId === null && discussion.publicReviewArtifactId === null;
}

export const DiscussionSettingsV1Schema = lazyZodSchema(() => z.strictObject({
  defaultResponder: z.optional(z.nullable(DiscussionSessionParticipantRefV1Schema)),
  // An absent check-in override inherits the Account choice; null explicitly never pauses.
  coordination: z.optional(z.strictObject({
    autonomousCheckIn: z.optional(z.strictObject({ afterTurns: AutonomousExchangeStateV1Schema.shape.afterTurns })),
  })),
}));
export type DiscussionSettingsV1 = z.infer<typeof DiscussionSettingsV1Schema>;
export const DiscussionSettingsV1StoredSchema = createStoredReadSchema(DiscussionSettingsV1Schema);
export const DiscussionDefaultResponderRefV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  DiscussionSessionParticipantRefV1Schema, DiscussionModelParticipantRefV1Schema,
]));
export type DiscussionDefaultResponderRefV1 = z.infer<typeof DiscussionDefaultResponderRefV1Schema>;

export const DiscussionSettingsReadV1Schema = lazyZodSchema(() => z.extend(DiscussionSettingsV1Schema, {
  defaultResponder: z.optional(z.nullable(DiscussionDefaultResponderRefV1Schema)),
}));
export type DiscussionSettingsReadV1 = z.infer<typeof DiscussionSettingsReadV1Schema>;

export const DiscussionSettingsSetRequestV1Schema = lazyZodSchema(() => z.strictObject({ settings: DiscussionSettingsReadV1Schema }));
export const DiscussionSettingsResponseV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  discussionId: DiscussionIdSchema, settings: z.omit(DiscussionSettingsV1Schema, { defaultResponder: true }),
})));
export type DiscussionSettingsResponseV1 = z.infer<typeof DiscussionSettingsResponseV1Schema>;

/** Accept either settings projection when reading from Homes that may predate negotiation. */
export const DiscussionSettingsNegotiatedResponseV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  discussionId: DiscussionIdSchema, settings: DiscussionSettingsReadV1Schema,
})));
export type DiscussionSettingsNegotiatedResponseV1 = z.infer<typeof DiscussionSettingsNegotiatedResponseV1Schema>;
