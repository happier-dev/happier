import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

export const WorkspaceFileOpenOptionsV1Schema = lazyZodSchema(() => z.strictObject({
  /** Exact file base when the producer's paths are not relative to the Session cwd. */
  rootPath: z.optional(z.string().check(z.minLength(1))),
  view: z.optional(z.enum(['view', 'changes', 'edit'])),
  /** Explicit raw-source intent bypasses contributed viewers without entering Edit. */
  viewer: z.optional(z.literal('text')),
  blame: z.optional(z.boolean()),
}));
