import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';

export const SessionFollowRuleIdV1Schema = lazyZodSchema(() => z.string().check(z.minLength(1)));
