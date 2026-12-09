import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { ManagedMachineFullV1Schema, ManagedOpaquePresetMachineV1Schema } from './managedMachineV1.js';

import { ManagedResourceDependencyV1Schema } from './managedResourceDependencyV1.js';
export { ManagedResourceDependencyV1Schema } from './managedResourceDependencyV1.js';

export type ManagedResourceDependencyV1 = z.infer<typeof ManagedResourceDependencyV1Schema>;
export type ManagedOpaquePresetResourceDependencyV1 = Extract<ManagedResourceDependencyV1, Readonly<{ opaquePreset: true }>>;

export function isManagedOpaquePresetResourceDependencyV1(
  value: ManagedResourceDependencyV1,
): value is ManagedOpaquePresetResourceDependencyV1 {
  return 'opaquePreset' in value;
}

/** Acknowledges the reviewed lifecycle; opaque presets cannot disclose native identity. */
export const ManagedResourceDispositionV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({
    managedId: ManagedMachineFullV1Schema.shape.id,
    expectedIntentRevision: ManagedMachineFullV1Schema.shape.intentRevision,
    expectedAllocation: ManagedMachineFullV1Schema.shape.allocation,
    expectedResource: ManagedMachineFullV1Schema.shape.resource,
    expectedNativeOperationRef: ManagedMachineFullV1Schema.shape.nativeOperationRef,
    expectedRecovery: ManagedMachineFullV1Schema.shape.recovery,
    responsibility: z.literal('manual'),
  }),
  z.strictObject({
    managedId: ManagedOpaquePresetMachineV1Schema.shape.id,
    expectedIntentRevision: ManagedOpaquePresetMachineV1Schema.shape.intentRevision,
    expectedAllocation: ManagedOpaquePresetMachineV1Schema.shape.allocation,
    opaquePreset: z.literal(true),
    responsibility: z.literal('manual'),
  }),
]));
export type ManagedResourceDispositionV1 = z.infer<typeof ManagedResourceDispositionV1Schema>;
export type ManagedOpaquePresetResourceDispositionV1 = Extract<ManagedResourceDispositionV1, Readonly<{ opaquePreset: true }>>;

export function isManagedOpaquePresetResourceDispositionV1(
  value: ManagedResourceDispositionV1,
): value is ManagedOpaquePresetResourceDispositionV1 {
  return 'opaquePreset' in value;
}
