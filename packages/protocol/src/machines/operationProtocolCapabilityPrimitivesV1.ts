import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

export const MachineOperationProtocolVersionsV1Schema = lazyZodSchema(() => z.readonly(z
  .tuple([z.literal(1)])));

export const MachineOperationProtocolCapabilityV1Schema = lazyZodSchema(() => z.readonly(z.strictObject({
  protocolVersions: MachineOperationProtocolVersionsV1Schema,
})));

/** Spawn V3 observes committed birth; V4 recovers asleep birth and admitted pre-Agent setup. */
export const MachineSessionSpawnProtocolCapabilityV1Schema = lazyZodSchema(() => z.readonly(z.strictObject({
  protocolVersions: z.union([
    MachineOperationProtocolVersionsV1Schema,
    z.readonly(z.tuple([z.literal(1), z.literal(2)])),
    z.readonly(z.tuple([z.literal(1), z.literal(2), z.literal(3)])),
    z.readonly(z.tuple([z.literal(1), z.literal(2), z.literal(3), z.literal(4)])),
  ]),
})));

export type MachineOperationProtocolCapabilityV1 = z.infer<
  typeof MachineOperationProtocolCapabilityV1Schema
>;
