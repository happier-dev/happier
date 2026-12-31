import { lazyZodSchema } from '../../lazyZodSchema.js';
import { asProtocolZod } from '../../plugins/actions/internalProtocolZodAdapter.js';
import { SessionIdSchema } from '../../sessions/idsV1.js';
import { z } from '../../zodRuntimePolicy.js';
import { RoleWorkspaceWritesV1Schema, type RoleWorkspaceWritesV1 } from '../../prompts/roles/roleWorkspaceWritesV1.js';

/** Portable Run responses carry this caller without loading start admission. */
export const AgentStartSessionCallerV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('session'),
  sessionId: asProtocolZod(SessionIdSchema),
  starterDepth: z.number().check(z.int(), z.nonnegative(), z.int()),
  turnDepth: z.number().check(z.int(), z.nonnegative(), z.int()),
}));
/** What a calling Run may not do. Starts from its Agent are held to the same. */
export type AgentStartCallerLimitsV1 = Readonly<{
  workspaceWrites?: RoleWorkspaceWritesV1;
  /** The Run may use these tools and no others. */
  onlyTools?: readonly string[];
}>;
export const AgentStartCallerLimitsV1Schema: z.ZodMiniType<AgentStartCallerLimitsV1> = lazyZodSchema(() => z.strictObject({
  workspaceWrites: z.optional(RoleWorkspaceWritesV1Schema), onlyTools: z.optional(z.array(z.string())),
}));
export type AgentStartSessionCallerV1 = Readonly<z.infer<typeof AgentStartSessionCallerV1Schema>>;
