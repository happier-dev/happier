import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { WorkflowDefinitionV1Schema } from '../../workflows/workflowV1.js';
import { asProtocolZod } from '../actions/internalProtocolZodAdapter.js';
import { PluginContributionLocalIdSchema } from '../contributionIdentity.js';
import { PluginLocalizedStringV2Schema } from './publicTypes.js';

// Schema construction must not import semantic admission and its contribution catalog.
/** Read-only plugin definitions use the same grammar as library workflows. */
export const PluginWorkflowContributionV1Schema = lazyZodSchema(() => z.strictObject({
  id: asProtocolZod(PluginContributionLocalIdSchema),
  title: PluginLocalizedStringV2Schema,
  description: z.optional(z.union([z.string(), PluginLocalizedStringV2Schema])),
  definition: WorkflowDefinitionV1Schema,
}));
export type PluginWorkflowContributionV1 = z.infer<typeof PluginWorkflowContributionV1Schema>;
