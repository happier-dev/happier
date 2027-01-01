import { defineStoredReadProjection, exactAnswerPart } from '../json/storedReadSchema.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

/** Discard newer advertised epochs, then validate the remaining list against its exact tuples. */
export function projectMachineProtocolVersions<T extends z.ZodMiniType>(
  schema: T,
  latest: number,
): T {
  return defineStoredReadProjection(schema, () => z.pipe(z.transform((value: unknown) => Array.isArray(value)
    ? value.filter((version: unknown) => typeof version !== 'number' || !Number.isSafeInteger(version) || version <= latest)
    : value), schema));
}

const INITIAL_MACHINE_OPERATION_PROTOCOL_VERSION = 1;

export const MachineOperationProtocolVersionsV1Schema = projectMachineProtocolVersions(
  lazyZodSchema(() => z.readonly(z.tuple([z.literal(INITIAL_MACHINE_OPERATION_PROTOCOL_VERSION)]))),
  INITIAL_MACHINE_OPERATION_PROTOCOL_VERSION,
);

export const MachineOperationProtocolCapabilityV1Schema = lazyZodSchema(() => z.readonly(z.strictObject({
  protocolVersions: exactAnswerPart(MachineOperationProtocolVersionsV1Schema),
})));

/** Spawn V3 observes committed birth; V4 recovers asleep birth and admitted pre-Agent setup. */
export const MachineSessionSpawnProtocolCapabilityV1Schema = lazyZodSchema(() => {
  const latest = 4;
  return z.readonly(z.strictObject({
    protocolVersions: exactAnswerPart(projectMachineProtocolVersions(z.union([
      MachineOperationProtocolVersionsV1Schema,
      z.readonly(z.tuple([z.literal(1), z.literal(2)])),
      z.readonly(z.tuple([z.literal(1), z.literal(2), z.literal(3)])),
      z.readonly(z.tuple([z.literal(1), z.literal(2), z.literal(3), z.literal(latest)])),
    ]), latest)),
  }));
});

export type MachineOperationProtocolCapabilityV1 = z.infer<
  typeof MachineOperationProtocolCapabilityV1Schema
>;
