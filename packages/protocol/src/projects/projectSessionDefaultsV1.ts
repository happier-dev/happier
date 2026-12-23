import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { AgentExecutionTargetV1Schema } from '../agents/executionTargetV1.js';
import { ProfileRecordIdV1Schema } from '../profiles/v2/profileId.js';
import { ManagedSessionDefaultsV1Schema } from '../teams/managedSessionDefaultsV1.js';

/** Non-content project choices; shared Source and private For me rows use the same payload. */
export const ProjectSessionDefaultsV1Schema = lazyZodSchema(() => z.safeExtend(ManagedSessionDefaultsV1Schema, {
  defaultAgentTarget: z.optional(AgentExecutionTargetV1Schema),
  startAsPresetId: z.optional(ProfileRecordIdV1Schema),
  preferredLocalCheckout: z.optional(z.enum(['same_folder', 'own_worktree'])),
}));
export type ProjectSessionDefaultsV1 = z.infer<typeof ProjectSessionDefaultsV1Schema>;
