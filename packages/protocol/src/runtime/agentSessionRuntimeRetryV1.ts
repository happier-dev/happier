import { z } from '../zodRuntimePolicy.js';

import { lazyZodSchema } from '../lazyZodSchema.js';
import { SafeIntegerSchema } from './agentSessionScalarsV1.js';

/** Payload-free native retry evidence, not terminal failure or retry policy. */
export const AgentSessionRuntimeRetryV1Schema = lazyZodSchema(() => z.strictObject({
  /** Absent when nobody counts, as while the host reads an unreachable vendor for hours. */
  attempt: z.optional(SafeIntegerSchema.check(z.positive())),
  /** Absolute Unix milliseconds supplied by the Agent. */
  nextRetryAtMs: z.optional(SafeIntegerSchema),
  reason: z.enum(['connection_failed', 'rate_limited', 'server_error', 'authentication_required', 'unknown']),
}));
export type AgentSessionRuntimeRetryV1 = z.infer<typeof AgentSessionRuntimeRetryV1Schema>;
