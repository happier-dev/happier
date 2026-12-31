import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';

/** Shared lifecycle vocabulary; independent of native checkpoint codecs. */
export const SessionTurnLifecycleStatusV1Schema = lazyZodSchema(() => z.enum([
    'in_progress', 'waiting', 'completed', 'cancelled', 'failed',
]));
export type SessionTurnLifecycleStatusV1 = z.infer<typeof SessionTurnLifecycleStatusV1Schema>;

/** Whose helpers still work when a Turn ends. */
export const SessionTurnHelpersOutV1Schema = lazyZodSchema(() => z.enum(['this_request', 'other_requests']));
export type SessionTurnHelpersOutV1 = z.infer<typeof SessionTurnHelpersOutV1Schema>;
