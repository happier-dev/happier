import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { CONCURRENT_COMPUTER_LIMIT_REACHED } from '../managed/managedRefusalCodeV1.js';
import { MachinePoolIdV1Schema } from './idV1.js';

export const MachinePoolCapacityBlockerV1Schema = lazyZodSchema(() => z.strictObject({
  machineId: z.string().check(z.minLength(1)),
  reason: z.enum(['machine_busy', 'session_target_reached']),
}));
export type MachinePoolCapacityBlockerV1 = z.infer<typeof MachinePoolCapacityBlockerV1Schema>;
export const MachinePoolCapacityWaitCodeV1Schema = lazyZodSchema(() => z.enum([
  'maximum_reached', 'preset_limit_reached', 'insufficient_credits', 'spend_limit_reached', CONCURRENT_COMPUTER_LIMIT_REACHED,
]));

export const machinePoolCapacityWaitFieldsV1 = () => ({
  blockers: z.array(MachinePoolCapacityBlockerV1Schema),
  code: z.optional(MachinePoolCapacityWaitCodeV1Schema),
});

export function hasMachinePoolCapacityWaitReasonV1(wait: Readonly<{
  blockers: readonly MachinePoolCapacityBlockerV1[];
  code?: z.infer<typeof MachinePoolCapacityWaitCodeV1Schema>;
}>): boolean {
  return wait.blockers.length > 0 || wait.code !== undefined;
}

export const MachinePoolCapacityWaitV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('waiting_for_capacity'),
  poolId: MachinePoolIdV1Schema,
  ...machinePoolCapacityWaitFieldsV1(),
}).check(z.refine(hasMachinePoolCapacityWaitReasonV1)));
export type MachinePoolCapacityWaitV1 = z.infer<typeof MachinePoolCapacityWaitV1Schema>;
