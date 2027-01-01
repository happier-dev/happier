import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { MachinePoolIdV1Schema } from './idV1.js';

export const MachinePoolCountV1Schema = lazyZodSchema(() => z.number().check(z.int(), z.positive(), z.maximum(2_147_483_647)));

export const MachinePoolPercentageV1Schema = lazyZodSchema(() => z.number().check(z.int(), z.gte(1), z.lte(100)));

export const MachinePoolStartOriginV1Schema = lazyZodSchema(() => z.enum(['press', 'automatic']));
export type MachinePoolStartOriginV1 = z.infer<typeof MachinePoolStartOriginV1Schema>;

export const MACHINE_POOL_PRESSURE_WATCH_EVENT_V1 = 'machine-pool-pressure:watch';
export const MACHINE_POOL_PRESSURE_CHANGE_EVENT_V1 = 'machine-pool-pressure:change';

function machinePoolPressureWatchFields() {
  return {
    poolId: MachinePoolIdV1Schema,
    maximumCpuBusyPercent: z.optional(MachinePoolPercentageV1Schema),
    minimumFreeMemoryPercent: z.optional(MachinePoolPercentageV1Schema),
  };
}

export const MachinePoolPressureWatchV1Schema = lazyZodSchema(() => z.strictObject({
  ...machinePoolPressureWatchFields(),
  /** Home has already observed this policy as full on an earlier daemon connection. */
  reportRoom: z.optional(z.literal(true)),
}));
export type MachinePoolPressureWatchV1 = z.infer<typeof MachinePoolPressureWatchV1Schema>;

/** Placement selected for a new worker. The receiving daemon makes the capacity decision. */
export const MachinePoolWorkerStartV1Schema = lazyZodSchema(() => z.strictObject({
  ...machinePoolPressureWatchFields(),
  startOrigin: MachinePoolStartOriginV1Schema,
  sessionsPerMachine: z.optional(MachinePoolCountV1Schema),
}));
export type MachinePoolWorkerStartV1 = z.infer<typeof MachinePoolWorkerStartV1Schema>;

const MachinePoolPressureVerdictV1Schema = lazyZodSchema(() => z.enum(['full', 'room']));
export const MachinePoolPressureReplyV1Schema = lazyZodSchema(() => z.nullable(MachinePoolPressureVerdictV1Schema));
export type MachinePoolPressureReplyV1 = z.infer<typeof MachinePoolPressureReplyV1Schema>;

export const MachinePoolPressureChangeV1Schema = lazyZodSchema(() => z.strictObject({
  ...machinePoolPressureWatchFields(),
  verdict: MachinePoolPressureVerdictV1Schema,
}));
export type MachinePoolPressureChangeV1 = z.infer<typeof MachinePoolPressureChangeV1Schema>;

/** A Pool's absent overrides are decided on the receiving computer. */
export function machinePoolPressurePolicyKeyV1(policy: MachinePoolPressureWatchV1): string {
  return JSON.stringify([policy.poolId, policy.maximumCpuBusyPercent, policy.minimumFreeMemoryPercent]);
}
