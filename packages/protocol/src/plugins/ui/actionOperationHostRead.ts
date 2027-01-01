import { ActionOperationSnapshotV1Schema } from '../../actions/operations/v1.js';
import { lazyDefinition, lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { projectZodProtocolSchema } from '../actions/internalProtocolZodAdapter.js';

/** Existing qualified operation and transport evidence, without reclassifying acceptance or settlement. */
export const PluginUiActionOperationHostReadResultV1Schema = lazyZodSchema(() => z.strictObject({
  operation: z.nullable(ActionOperationSnapshotV1Schema),
  observation: z.enum(['available', 'reconnecting', 'unavailable']),
}));
export type PluginUiActionOperationHostReadResultV1 = z.infer<typeof PluginUiActionOperationHostReadResultV1Schema>;
export const PluginUiActionOperationHostReadResultV1ProtocolSchema = lazyDefinition(() =>
  projectZodProtocolSchema(PluginUiActionOperationHostReadResultV1Schema));
