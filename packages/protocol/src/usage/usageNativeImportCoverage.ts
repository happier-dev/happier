import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';

/** Account-retained records. The Machine's capture progress and settlement stay on the Machine. */
export const UsageNativeImportCoverageResultSchema = lazyZodSchema(() => z.strictObject({
  imports: z.array(z.strictObject({
    machineId: z.string().check(z.minLength(1)),
    agentId: z.string().check(z.minLength(1)),
    recordCount: z.number().check(z.int(), z.positive()),
    firstObservedAtMs: z.number().check(z.int()),
    lastObservedAtMs: z.number().check(z.int()),
    lastReceivedAtMs: z.number().check(z.int()),
  })),
}));
export type UsageNativeImportCoverageResult = z.infer<typeof UsageNativeImportCoverageResultSchema>;
