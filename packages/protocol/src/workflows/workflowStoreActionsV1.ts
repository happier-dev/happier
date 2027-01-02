import { WorkflowDefinitionCreateResultV1Schema } from './actionsV1.js';
import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { RegistryItemPointerV1Schema } from '../registries/registryContentRefV1.js';
import { RegistryCopyLineageV1Schema, createStoreCopyUpdateStatusV1Schema } from '../registries/registryCopyLineageV1.js';
import { WorkflowDefinitionV1Schema } from './workflowV1.js';
import { WorkflowArtifactRevisionV1Schema, WorkflowDefinitionMetadataV1Schema } from './workflowDefinitionV1.js';
import { WorkflowDefinitionIdV1Schema } from './workflowIdsV1.js';
import { RegistryCopyMemberKeyV1Schema } from '../registries/registryCopyLineageV1.js';
import { StoreWorkflowAutomationRecipeV1Schema } from '../registries/storeWorkflowAutomationRecipeV1.js';

export const WorkflowStoreSetupV1Schema = lazyZodSchema(() => {
  const identity = z.string().check(z.uuid());
  const copyIds = z.record(RegistryCopyMemberKeyV1Schema, identity);
  return z.strictObject({
    definitionId: identity,
    definition: WorkflowDefinitionV1Schema,
    title: WorkflowDefinitionMetadataV1Schema.shape.title,
    description: WorkflowDefinitionMetadataV1Schema.shape.description,
    memberIds: copyIds,
    promptIds: copyIds,
  });
});
export const WORKFLOW_STORE_SETUP_ROOT_CONFLICT_V1 = 'store_workflow_setup_root_conflict';

export type WorkflowStoreSetupV1 = z.infer<typeof WorkflowStoreSetupV1Schema>;
export const WorkflowStoreAdoptInputV1Schema = lazyZodSchema(() => z.strictObject({
  source: RegistryItemPointerV1Schema,
  setup: z.optional(WorkflowStoreSetupV1Schema),
}));
export const WorkflowStoreAdoptResultV1Schema = lazyZodSchema(() => z.strictObject({
  definitionId: WorkflowDefinitionIdV1Schema,
  receipt: z.optional(WorkflowDefinitionCreateResultV1Schema),
}));
export const WorkflowStoreVersionInputV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ lineage: RegistryCopyLineageV1Schema, latestVersion: z.string() }),
  z.strictObject({ definitionId: WorkflowDefinitionIdV1Schema, latestVersion: z.string() }),
]));
export type WorkflowStoreVersionInputV1 = z.infer<typeof WorkflowStoreVersionInputV1Schema>;
const WorkflowStoreComparisonContentV1Schema = lazyZodSchema(() => z.strictObject({
  title: z.string(), definition: WorkflowDefinitionV1Schema,
  description: WorkflowDefinitionMetadataV1Schema.shape.description,
  automations: z.array(StoreWorkflowAutomationRecipeV1Schema),
}));
const WorkflowStoreComparisonPromptV1Schema = lazyZodSchema(() => z.strictObject({
  title: z.string(), markdown: z.string(),
}));
export const WorkflowStoreVersionResultV1Schema = lazyZodSchema(() => z.strictObject({
  title: z.string(), description: z.string(), definition: WorkflowDefinitionV1Schema,
  comparison: z.optional(z.strictObject({
    automations: z.strictObject({ local: z.array(StoreWorkflowAutomationRecipeV1Schema), current: z.array(StoreWorkflowAutomationRecipeV1Schema) }),
    members: z.array(z.strictObject({ key: RegistryCopyMemberKeyV1Schema, definitionId: WorkflowDefinitionIdV1Schema,
      local: z.optional(WorkflowStoreComparisonContentV1Schema), current: z.optional(WorkflowStoreComparisonContentV1Schema) })),
    prompts: z.optional(z.array(z.strictObject({ key: RegistryCopyMemberKeyV1Schema,
      local: z.optional(WorkflowStoreComparisonPromptV1Schema), current: z.optional(WorkflowStoreComparisonPromptV1Schema),
      locallyModified: z.optional(z.literal(true)),
    }))),
  })),
}));
export type WorkflowStoreVersionResultV1 = z.infer<typeof WorkflowStoreVersionResultV1Schema>;
export const WorkflowStoreCheckInputV1Schema = lazyZodSchema(() => z.strictObject({ kind: z.literal('workflow'), definitionId: WorkflowDefinitionIdV1Schema }));
export const WorkflowStoreUpdateCheckResultV1Schema = lazyZodSchema(() => createStoreCopyUpdateStatusV1Schema({
  latestTitle: z.optional(z.string()), memberContentChanged: z.optional(z.literal(true)),
}));
export const WorkflowStoreApplyInputV1Schema = lazyZodSchema(() => z.strictObject({
  definitionId: WorkflowDefinitionIdV1Schema, expectedRevision: WorkflowArtifactRevisionV1Schema,
  latestVersion: z.string(), mode: z.enum(['replace_unedited', 'replace_confirmed', 'copy_separate']),
  setup: z.optional(WorkflowStoreSetupV1Schema),
}));
export const WorkflowStoreCheckResultV1Schema = lazyZodSchema(() => z.nullable(WorkflowStoreUpdateCheckResultV1Schema));
export type WorkflowStoreUpdateCheckResultV1 = z.infer<typeof WorkflowStoreUpdateCheckResultV1Schema>;
