import { z } from 'zod/mini';

export const SessionInputLiveWorkSchema = z.strictObject({
  nativeRuntimeActivity: z.optional(z.enum(['active', 'settled', 'unknown'])),
  session: z.enum(['active', 'settled', 'unknown']),
  input: z.enum(['active', 'settled', 'unknown']),
  agents: z.optional(z.enum(['active', 'settled', 'unknown'])),
  attention: z.optional(z.enum(['active', 'settled', 'unknown'])),
  agentsActiveCount: z.optional(z.number().check(z.int(), z.nonnegative())),
  settledAt: z.optional(z.number().check(z.int(), z.nonnegative())),
});
