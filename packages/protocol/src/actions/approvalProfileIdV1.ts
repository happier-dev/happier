import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { projectZodProtocolSchema } from '../plugins/actions/internalProtocolZodAdapter.js';

/** Reference identity is independent of the Action policy overlay and catalog. */
export const ApprovalProfileIdV1Schema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1)));

export const ApprovalProfileIdV1ProtocolSchema = projectZodProtocolSchema(ApprovalProfileIdV1Schema);

export const ApprovalProfileResolutionV1Schema = lazyZodSchema(() => z.strictObject({
  status: z.enum(['available', 'missing']),
  requestedId: ApprovalProfileIdV1Schema,
}));
export type ApprovalProfileResolutionV1 = Readonly<z.infer<typeof ApprovalProfileResolutionV1Schema>>;

export const WorkflowApprovalProfileSourceV1Schema = lazyZodSchema(() => z.enum([
  'step', 'workflow', 'trigger', 'outside_start',
]));
export type WorkflowApprovalProfileSourceV1 = z.infer<typeof WorkflowApprovalProfileSourceV1Schema>;

export const OUTSIDE_WORKFLOW_START_SOURCE_KINDS_V1 = [
  'webhook', 'external_channel', 'external_event', 'github_event', 'mcp_event', 'folder_drop', 'plugin_event',
] as const;
export const OutsideWorkflowStartSourceKindV1Schema = lazyZodSchema(() => z.enum(OUTSIDE_WORKFLOW_START_SOURCE_KINDS_V1));
export type OutsideWorkflowStartSourceKindV1 = z.infer<typeof OutsideWorkflowStartSourceKindV1Schema>;
