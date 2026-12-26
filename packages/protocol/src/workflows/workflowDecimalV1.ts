import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

export const WorkflowDecimalV1Schema = lazyZodSchema(() => z.string().check(z.regex(/^(0|[1-9][0-9]*)$/, 'Expected a canonical nonnegative decimal string')));
export type WorkflowDecimalV1 = z.infer<typeof WorkflowDecimalV1Schema>;
