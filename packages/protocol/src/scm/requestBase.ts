import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

import { ScmGitIdentitySchema } from './gitIdentity.js';
import { ScmBackendPreferenceSchema } from './backendIdentity.js';

export const ScmRequestBaseSchema = lazyZodSchema(() => z.object({
  cwd: z.optional(z.string()),
  gitIdentity: z.optional(ScmGitIdentitySchema),
  /** Another person's turn in the executing Account's Session. The Machine that runs it holds their name, which never travels here. */
  gitIdentityOfTurn: z.optional(z.strictObject({ sessionId: z.string(), accountId: z.string(), messageId: z.string() })),
  backendPreference: z.optional(ScmBackendPreferenceSchema),
  outcomeVersion: z.optional(z.literal(1)),
}));
export type ScmRequestBase = z.infer<typeof ScmRequestBaseSchema>;
