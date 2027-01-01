import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { SessionUserActionRequiredOccurrenceV1Schema } from '../userActionRequiredOccurrenceV1.js';

// Kept apart from the metadata schemas: message replies need it, and those schemas load through them.
// It accompanies the Agent state, so an unknown field is dropped instead of refusing that write.
export const SessionAgentStateActivitySummaryV1Schema = lazyZodSchema(() => z.object({
  pendingPermissionRequestCount: z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)),
  pendingUserActionRequestCount: z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)),
  pendingRequestNewestCreatedAt: z.nullable(z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER))),
  /** Newly pending main-turn requests, committed with this exact Agent-state revision. */
  newUserActionRequiredOccurrences: z.optional(z.array(SessionUserActionRequiredOccurrenceV1Schema)),
  /** This revision closes a question by committing an answer for Session wake delivery. */
  hasNewSessionQuestionAnswer: z.optional(z.literal(true)),
}));
