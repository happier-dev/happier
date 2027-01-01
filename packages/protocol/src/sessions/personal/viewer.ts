import { createAnswerReadSchema } from '../../json/storedReadSchema.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

import { SessionFollowFactsV1Schema, type SessionFollowFactsV1 } from '../follow/accountFollow.js';
import { SessionPersonalAttentionProjectionV1Schema, type SessionPersonalAttentionProjectionV1 } from './attention.js';
import { SessionEffectiveNotificationV1Schema, type SessionEffectiveNotificationV1 } from './eventEligibility.js';
import { ViewerReadStateV1Schema, type ViewerReadStateV1 } from './readState.js';
import { SessionPersonalRelevanceV1Schema, type SessionPersonalRelevanceV1 } from './relevance.js';

/** Home computes an inception boundary; only the authorized client decides whether this rule matches. */
export const SessionPersonalRuleReadStateV1Schema = lazyZodSchema(() => z.strictObject({
  ruleId: z.string().check(z.minLength(1)),
  ruleVersion: z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)),
  readState: ViewerReadStateV1Schema,
}));
export type SessionPersonalRuleReadStateV1 = z.infer<typeof SessionPersonalRuleReadStateV1Schema>;

/** Home-observed open requests after subtracting waiting native answers. */
export const RemainingNativeRequestCountsV1Schema = lazyZodSchema(() => {
  const count = z.number().check(z.int(), z.nonnegative());
  return z.strictObject({
    permission: count,
    userAction: count,
    sharedActionConfirmation: count,
    agentStateVersion: count,
    pendingVersion: count,
  });
});
export type RemainingNativeRequestCountsV1 = Readonly<z.infer<typeof RemainingNativeRequestCountsV1Schema>>;

/** Account-private read projection; additive outer facts are safely dropped, while each known nested fact stays closed. */
export const SessionViewerProjectionV1Schema = lazyZodSchema(() => z.object({
  readState: ViewerReadStateV1Schema,
  ruleReadStates: z.optional(z.readonly(z.array(SessionPersonalRuleReadStateV1Schema))),
  /** Own-Account organization assignments held by membership query pages. */
  tagIds: z.optional(z.readonly(z.array(z.string().check(z.minLength(1))))),
  latestFailureSeq: z.nullable(z.number().check(z.int(), z.gte(0))),
  relevance: SessionPersonalRelevanceV1Schema,
  attention: SessionPersonalAttentionProjectionV1Schema,
  remainingNativeRequestCountsV1: z.optional(RemainingNativeRequestCountsV1Schema),
  follow: SessionFollowFactsV1Schema,
  notification: SessionEffectiveNotificationV1Schema,
}));
export const SessionViewerProjectionV1AnswerSchema: typeof SessionViewerProjectionV1Schema =
  createAnswerReadSchema(SessionViewerProjectionV1Schema);

export type SessionViewerProjectionV1 = Readonly<{
  readState: ViewerReadStateV1;
  /** Private read projections, never Follow membership, match evidence or persisted cursors. */
  ruleReadStates?: readonly SessionPersonalRuleReadStateV1[];
  tagIds?: readonly string[];
  latestFailureSeq: number | null;
  relevance: SessionPersonalRelevanceV1;
  attention: SessionPersonalAttentionProjectionV1;
  remainingNativeRequestCountsV1?: RemainingNativeRequestCountsV1;
  follow: SessionFollowFactsV1;
  notification: SessionEffectiveNotificationV1;
}>;
