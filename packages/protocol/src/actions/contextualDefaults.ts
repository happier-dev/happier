import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

/** Host-stamped values that an Action tool may omit from model input. */
export const ActionContextualDefaultsSchema = lazyZodSchema(() => z.strictObject({
  sessionId: z.optional(z.literal('current_session')),
  serverId: z.optional(z.literal('current_session_server')),
  machineId: z.optional(z.literal('current_session_machine')),
  rootPath: z.optional(z.literal('current_session_root')),
  workspace: z.optional(z.enum(['current_session_workspace', 'current_session_workspace_config'])),
  discussionId: z.optional(z.literal('current_discussion')),
  artifactId: z.optional(z.literal('current_artifact')),
  expectedRevision: z.optional(z.literal('current_artifact_revision')),
}));

export type ActionContextualDefaults = z.infer<typeof ActionContextualDefaultsSchema>;
