import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import {
  ManagedNativeOperationReferenceV1Schema,
  ManagedRecoveryHintV1Schema,
  ManagedResourceDependencyV1Schema,
  ManagedResourceV1Schema,
  managedResourceLifecycleFieldsV1,
} from './managedResourceDependencyV1.js';
export { ManagedResourceDependencyV1Schema } from './managedResourceDependencyV1.js';

export type ManagedResourceDependencyV1 = z.infer<typeof ManagedResourceDependencyV1Schema>;
export type ManagedOpaquePresetResourceDependencyV1 = Extract<ManagedResourceDependencyV1, Readonly<{ opaquePreset: true }>>;

export function isManagedOpaquePresetResourceDependencyV1(
  value: ManagedResourceDependencyV1,
): value is ManagedOpaquePresetResourceDependencyV1 {
  return 'opaquePreset' in value;
}

/** Acknowledges the reviewed lifecycle; opaque presets cannot disclose native identity. */
export const ManagedResourceDispositionV1Schema = lazyZodSchema(() => {
  const lifecycle = managedResourceLifecycleFieldsV1();
  return z.union([
    z.strictObject({
      managedId: lifecycle.id,
      expectedIntentRevision: lifecycle.intentRevision,
      expectedAllocation: lifecycle.allocation,
      expectedResource: z.optional(ManagedResourceV1Schema),
      expectedNativeOperationRef: z.optional(ManagedNativeOperationReferenceV1Schema),
      expectedRecovery: z.optional(ManagedRecoveryHintV1Schema),
      responsibility: z.literal('manual'),
    }),
    z.strictObject({
      managedId: lifecycle.id,
      expectedIntentRevision: lifecycle.intentRevision,
      expectedAllocation: lifecycle.allocation,
      opaquePreset: z.literal(true),
      responsibility: z.literal('manual'),
    }),
  ]);
});
export type ManagedResourceDispositionV1 = z.infer<typeof ManagedResourceDispositionV1Schema>;
export type ManagedOpaquePresetResourceDispositionV1 = Extract<ManagedResourceDispositionV1, Readonly<{ opaquePreset: true }>>;

export function isManagedOpaquePresetResourceDispositionV1(
  value: ManagedResourceDispositionV1,
): value is ManagedOpaquePresetResourceDispositionV1 {
  return 'opaquePreset' in value;
}
