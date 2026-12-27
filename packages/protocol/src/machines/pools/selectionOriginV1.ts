import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { MachinePoolIdV1Schema } from './idV1.js';

export const MachinePoolSelectionOriginV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('machine_pool'),
  poolId: MachinePoolIdV1Schema,
}));
export type MachinePoolSelectionOriginV1 = z.infer<typeof MachinePoolSelectionOriginV1Schema>;
