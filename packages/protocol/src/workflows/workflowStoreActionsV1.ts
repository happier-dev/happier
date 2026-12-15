import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { RegistryItemPointerV1Schema } from '../registries/registryContentRefV1.js';
import { RegistryCopyLineageV1Schema, createStoreCopyUpdateStatusV1Schema } from '../registries/registryCopyLineageV1.js';
import { WorkflowDefinitionV1Schema } from './workflowV1.js';
import { WorkflowArtifactRevisionV1Schema } from './workflowDefinitionV1.js';
import { WorkflowDefinitionIdV1Schema } from './workflowIdsV1.js';

export const WorkflowStoreAdoptInputV1Schema = lazyZodSchema(() => z.strictObject({ source: RegistryItemPointerV1Schema }));
export const WorkflowStoreAdoptResultV1Schema = lazyZodSchema(() => z.strictObject({ definitionId: WorkflowDefinitionIdV1Schema }));
export const WorkflowStoreVersionInputV1Schema = lazyZodSchema(() => z.strictObject({ lineage: RegistryCopyLineageV1Schema, latestVersion: z.string() }));
export const WorkflowStoreVersionResultV1Schema = lazyZodSchema(() => z.strictObject({ title: z.string(), description: z.string(), definition: WorkflowDefinitionV1Schema }));
export const WorkflowStoreCheckInputV1Schema = lazyZodSchema(() => z.strictObject({ kind: z.literal('workflow'), definitionId: WorkflowDefinitionIdV1Schema }));
export const WorkflowStoreUpdateCheckResultV1Schema = lazyZodSchema(() => createStoreCopyUpdateStatusV1Schema({
  latestTitle: z.optional(z.string()), memberContentChanged: z.optional(z.literal(true)),
}));
export const WorkflowStoreApplyInputV1Schema = lazyZodSchema(() => z.strictObject({
  definitionId: WorkflowDefinitionIdV1Schema, expectedRevision: WorkflowArtifactRevisionV1Schema,
  latestVersion: z.string(), mode: z.enum(['replace_unedited', 'replace_confirmed', 'copy_separate']),
}));
export const WorkflowStoreCheckResultV1Schema = lazyZodSchema(() => z.nullable(WorkflowStoreUpdateCheckResultV1Schema));
export type WorkflowStoreUpdateCheckResultV1 = z.infer<typeof WorkflowStoreUpdateCheckResultV1Schema>;
