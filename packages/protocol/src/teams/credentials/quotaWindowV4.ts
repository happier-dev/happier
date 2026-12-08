import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

/** The allowance window disclosed to a Team credential recipient. */
export const TeamCredentialQuotaWindowV4Schema = lazyZodSchema(() => z.strictObject({
  meterId: z.string().check(z.minLength(1)),
  label: z.string().check(z.minLength(1)),
  windowDurationMs: z.nullable(z.number().check(z.positive())),
  remainingPct: z.number().check(z.minimum(0), z.maximum(100)),
  resetsAt: z.nullable(z.number().check(z.int(), z.nonnegative())),
}));
