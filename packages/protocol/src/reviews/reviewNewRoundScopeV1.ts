import { z } from '../zodRuntimePolicy.js';

export const ReviewNewRoundScopeV1Schema = z.enum(['all_changes', 'new_commits']);
export type ReviewNewRoundScopeV1 = z.infer<typeof ReviewNewRoundScopeV1Schema>;

export const ReviewNewRoundRefusalV1Schema = z.enum(['baseline_unavailable', 'no_new_commits', 'baseline_not_ancestor']);
export type ReviewNewRoundRefusalV1 = z.infer<typeof ReviewNewRoundRefusalV1Schema>;
