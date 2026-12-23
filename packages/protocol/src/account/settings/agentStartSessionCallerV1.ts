import { lazyZodSchema } from '../../lazyZodSchema.js';
import { asProtocolZod } from '../../plugins/actions/internalProtocolZodAdapter.js';
import { SessionIdSchema } from '../../sessions/idsV1.js';
import { z } from '../../zodRuntimePolicy.js';

/** Portable Run responses carry this caller without loading start admission. */
export const AgentStartSessionCallerV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('session'),
  sessionId: asProtocolZod(SessionIdSchema),
  starterDepth: z.number().check(z.int(), z.nonnegative(), z.int()),
  turnDepth: z.number().check(z.int(), z.nonnegative(), z.int()),
}));
export type AgentStartSessionCallerV1 = Readonly<z.infer<typeof AgentStartSessionCallerV1Schema>>;
