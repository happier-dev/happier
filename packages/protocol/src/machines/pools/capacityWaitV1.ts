import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { MachinePoolIdV1Schema } from './idV1.js';

export const MachinePoolCapacityBlockerV1Schema = lazyZodSchema(() => z.strictObject({
  machineId: z.string().check(z.minLength(1)),
  reason: z.enum(['machine_busy', 'session_target_reached']),
}));
export type MachinePoolCapacityBlockerV1 = z.infer<typeof MachinePoolCapacityBlockerV1Schema>;
export const MachinePoolCapacityWaitV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('waiting_for_capacity'),
  poolId: MachinePoolIdV1Schema,
  blockers: z.array(MachinePoolCapacityBlockerV1Schema).check(z.minLength(1)),
}));
export type MachinePoolCapacityWaitV1 = z.infer<typeof MachinePoolCapacityWaitV1Schema>;
