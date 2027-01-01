import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

export const ManagedHomeIdV1Schema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1)));
export type ManagedHomeIdV1 = z.infer<typeof ManagedHomeIdV1Schema>;
