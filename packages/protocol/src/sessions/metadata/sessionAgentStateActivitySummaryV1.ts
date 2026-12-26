import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { SessionUserActionRequiredOccurrenceV1Schema } from '../userActionRequiredOccurrenceV1.js';

// Kept apart from the metadata schemas: message replies need it, and those schemas load through them.
export const SessionAgentStateActivitySummaryV1Schema = lazyZodSchema(() => z.strictObject({
  pendingPermissionRequestCount: z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)),
  pendingUserActionRequestCount: z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)),
  pendingRequestNewestCreatedAt: z.nullable(z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER))),
  /** Newly pending main-turn requests, committed with this exact Agent-state revision. */
  newUserActionRequiredOccurrences: z.optional(z.array(SessionUserActionRequiredOccurrenceV1Schema)),
}));
