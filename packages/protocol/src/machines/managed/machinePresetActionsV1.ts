import { z } from '../../zodRuntimePolicy.js';
import { ManagedMachinePresetPrepareInputV1Schema } from './managedMachinePresetRevisionV1.js';
export { ManagedMachinePresetPrepareInputV1Schema, type ManagedMachinePresetPrepareInputV1 } from './managedMachinePresetRevisionV1.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { MACHINE_PRESET_ACTION_IDS_V1, MACHINE_PRESET_HTTP_ACTION_IDS_V1,
  MACHINE_PRESET_PREPARE_ACTION_ID_V1, type MachinePresetActionIdV1, type MachinePresetHttpActionIdV1 } from './machinePresetActionIdsV1.js';
import { ActionOperationAcceptedResultSchema } from '../../actions/actionExecutionResult.js';
import { MachineSetupSavedSourceReferenceV1Schema } from '../setup/machineSetupSourcesV1.js';
import { ManagedMachinePresetContentV1Schema } from './managedMachinePresetContentSchemaV1.js';
import {
  ManagedMachinePresetCreateInputV1Schema, ManagedMachinePresetGetInputV1Schema,
  ManagedMachinePresetGetResultV1Schema, ManagedMachinePresetListInputV1Schema,
  ManagedMachinePresetListResultV1Schema, ManagedMachinePresetRevisionInputV1Schema,
  ManagedMachinePresetUpdateInputV1Schema, PresetMutationResultV1Schema,
} from './managedMachinePresetV1.js';

export { MACHINE_PRESET_ACTION_IDS_V1, MACHINE_PRESET_HTTP_ACTION_IDS_V1, MACHINE_PRESET_PREPARE_ACTION_ID_V1,
  type MachinePresetActionIdV1, type MachinePresetHttpActionIdV1 } from './machinePresetActionIdsV1.js';
export const MachinePresetActionIdV1Schema = lazyZodSchema(() => z.enum(MACHINE_PRESET_ACTION_IDS_V1));
export const MachinePresetHttpActionIdV1Schema = lazyZodSchema(() => z.enum(MACHINE_PRESET_HTTP_ACTION_IDS_V1));
export const MachinePresetWireInputSchemasV1: {
  readonly 'machines.presets.list': typeof ManagedMachinePresetListInputV1Schema;
  readonly 'machines.presets.get': typeof ManagedMachinePresetGetInputV1Schema;
  readonly 'machines.presets.create': typeof ManagedMachinePresetCreateInputV1Schema;
  readonly 'machines.presets.update': typeof ManagedMachinePresetUpdateInputV1Schema;
  readonly 'machines.presets.archive': typeof ManagedMachinePresetRevisionInputV1Schema;
  readonly 'machines.presets.restore': typeof ManagedMachinePresetRevisionInputV1Schema;
  readonly [MACHINE_PRESET_PREPARE_ACTION_ID_V1]: typeof ManagedMachinePresetPrepareInputV1Schema;
} = {
  'machines.presets.list': ManagedMachinePresetListInputV1Schema,
  'machines.presets.get': ManagedMachinePresetGetInputV1Schema,
  'machines.presets.create': ManagedMachinePresetCreateInputV1Schema,
  'machines.presets.update': ManagedMachinePresetUpdateInputV1Schema,
  'machines.presets.archive': ManagedMachinePresetRevisionInputV1Schema,
  'machines.presets.restore': ManagedMachinePresetRevisionInputV1Schema,
  [MACHINE_PRESET_PREPARE_ACTION_ID_V1]: ManagedMachinePresetPrepareInputV1Schema,
} as const satisfies Record<MachinePresetActionIdV1, z.ZodMiniType>;
export const MachinePresetWireOutputSchemasV1: {
  readonly 'machines.presets.list': typeof ManagedMachinePresetListResultV1Schema;
  readonly 'machines.presets.get': typeof ManagedMachinePresetGetResultV1Schema;
  readonly 'machines.presets.create': typeof PresetMutationResultV1Schema;
  readonly 'machines.presets.update': typeof PresetMutationResultV1Schema;
  readonly 'machines.presets.archive': typeof PresetMutationResultV1Schema;
  readonly 'machines.presets.restore': typeof PresetMutationResultV1Schema;
  readonly [MACHINE_PRESET_PREPARE_ACTION_ID_V1]: typeof ActionOperationAcceptedResultSchema;
} = {
  'machines.presets.list': ManagedMachinePresetListResultV1Schema,
  'machines.presets.get': ManagedMachinePresetGetResultV1Schema,
  'machines.presets.create': PresetMutationResultV1Schema,
  'machines.presets.update': PresetMutationResultV1Schema,
  'machines.presets.archive': PresetMutationResultV1Schema,
  'machines.presets.restore': PresetMutationResultV1Schema,
  [MACHINE_PRESET_PREPARE_ACTION_ID_V1]: ActionOperationAcceptedResultSchema,
} as const satisfies Record<MachinePresetActionIdV1, z.ZodMiniType>;
export const MachinePresetCaptureInputV1Schema = lazyZodSchema(() => z.strictObject({
  homeId: ManagedMachinePresetCreateInputV1Schema.shape.homeId,
  id: ManagedMachinePresetCreateInputV1Schema.shape.id,
  owner: z.strictObject({ kind: z.literal('account'), accountId: ManagedMachinePresetCreateInputV1Schema.shape.id }),
  capture: z.strictObject({
    machineId: ManagedMachinePresetCreateInputV1Schema.shape.id,
    desiredRevision: ManagedMachinePresetRevisionInputV1Schema.shape.expectedRevision,
    name: ManagedMachinePresetContentV1Schema.shape.name,
    sources: z.array(MachineSetupSavedSourceReferenceV1Schema).check(z.minLength(1)),
    omittedItems: z.optional(z.array(z.strictObject({
      sourceIndex: z.number().check(z.int(), z.nonnegative()),
      itemIndex: z.number().check(z.int(), z.nonnegative()),
    }))),
  }),
}));
export type MachinePresetCaptureInputV1 = z.infer<typeof MachinePresetCaptureInputV1Schema>;
const MachinePresetCaptureResultV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('captured'),
  presetId: ManagedMachinePresetCreateInputV1Schema.shape.id,
  revision: ManagedMachinePresetRevisionInputV1Schema.shape.expectedRevision,
}));
export const MachinePresetActionInputSchemasV1 = {
  ...MachinePresetWireInputSchemasV1,
  'machines.presets.create': lazyZodSchema(() => z.union([ManagedMachinePresetCreateInputV1Schema, MachinePresetCaptureInputV1Schema])),
} as const;
export const MachinePresetActionOutputSchemasV1 = {
  ...MachinePresetWireOutputSchemasV1,
  'machines.presets.create': lazyZodSchema(() => z.union([PresetMutationResultV1Schema, MachinePresetCaptureResultV1Schema])),
} as const;
export type MachinePresetWireInputV1<T extends MachinePresetHttpActionIdV1 = MachinePresetHttpActionIdV1> =
  z.infer<typeof MachinePresetWireInputSchemasV1[T]>;
export type MachinePresetWireOutputV1<T extends MachinePresetHttpActionIdV1 = MachinePresetHttpActionIdV1> =
  z.infer<typeof MachinePresetWireOutputSchemasV1[T]>;
export type MachinePresetActionInputV1<T extends MachinePresetActionIdV1 = MachinePresetActionIdV1> =
  z.infer<typeof MachinePresetActionInputSchemasV1[T]>;
export type MachinePresetActionOutputV1<T extends MachinePresetActionIdV1 = MachinePresetActionIdV1> =
  z.infer<typeof MachinePresetActionOutputSchemasV1[T]>;
export function machinePresetActionEndpointPathV1(actionId: MachinePresetHttpActionIdV1): string {
  return `/v1/machines/presets/${actionId.slice('machines.presets.'.length)}`;
}
