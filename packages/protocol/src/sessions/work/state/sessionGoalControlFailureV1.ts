import { lazyZodSchema } from '../../../lazyZodSchema.js';
import { z } from '../../../zodRuntimePolicy.js';

/** Content-free settlement evidence; never carry the native error or command here. */
export const SessionGoalControlFailureV1Schema = lazyZodSchema(() => z.strictObject({
  phase: z.enum(['native_effect', 'provider_completion', 'tail_drain',
    'missing_matching_publication', 'host_publication_rejected']),
}));
export type SessionGoalControlFailureV1 = z.infer<typeof SessionGoalControlFailureV1Schema>;
