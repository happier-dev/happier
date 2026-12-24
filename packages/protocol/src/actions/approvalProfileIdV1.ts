import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { projectZodProtocolSchema } from '../plugins/actions/internalProtocolZodAdapter.js';

/** Reference identity is independent of the Action policy overlay and catalog. */
export const EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID = 'builtin:external_restricted' as const;
export const READ_ONLY_APPROVAL_PROFILE_ID = 'builtin:read_only' as const;
export const ApprovalProfileIdV1Schema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1)));

export const ApprovalProfileIdV1ProtocolSchema = projectZodProtocolSchema(ApprovalProfileIdV1Schema);

export const ApprovalProfileResolutionV1Schema = lazyZodSchema(() => z.strictObject({
  status: z.enum(['available', 'missing']),
  requestedId: ApprovalProfileIdV1Schema,
}));
export type ApprovalProfileResolutionV1 = Readonly<z.infer<typeof ApprovalProfileResolutionV1Schema>>;

export const WorkflowApprovalProfileSourceV1Schema = lazyZodSchema(() => z.enum([
  'step', 'workflow', 'trigger',
  // Strangers can write to the trigger's source and nobody chose how its Runs act, so they ask.
  'outside_start',
]));
export type WorkflowApprovalProfileSourceV1 = z.infer<typeof WorkflowApprovalProfileSourceV1Schema>;

export const OUTSIDE_WORKFLOW_START_SOURCE_KINDS_V1 = [
  'webhook', 'external_channel', 'external_event', 'github_event', 'mcp_event', 'folder_drop', 'plugin_event',
] as const;
export const OutsideWorkflowStartSourceKindV1Schema = lazyZodSchema(() => z.enum(OUTSIDE_WORKFLOW_START_SOURCE_KINDS_V1));
export type OutsideWorkflowStartSourceKindV1 = z.infer<typeof OutsideWorkflowStartSourceKindV1Schema>;

export type SessionOriginSourceKindV1 = OutsideWorkflowStartSourceKindV1 | 'interactive' | 'schedule';

const outsideStartSourceKinds: ReadonlySet<SessionOriginSourceKindV1> = new Set(OUTSIDE_WORKFLOW_START_SOURCE_KINDS_V1);

export function isOutsideStartSourceKindV1(kind: SessionOriginSourceKindV1): kind is OutsideWorkflowStartSourceKindV1 {
  return outsideStartSourceKinds.has(kind);
}

/**
 * The fields that choose an approval profile in an Action's input: `selected` for the work itself,
 * `trigger` for the Runs one trigger starts. A new field belongs here, so an Agent's choice through
 * it still needs a person.
 */
export const APPROVAL_PROFILE_CHOICE_FIELDS_V1 = { selected: 'approvalProfileId', trigger: 'defaultApprovalProfileId' } as const;

/**
 * Resolves the default `approvalProfileId` attached when a source creates
 * a Session: honors an explicit per-source `defaultApprovalProfileId` (including `null` to
 * opt out to the Account default), defaults untrusted external sources to
 * `EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID`, and leaves interactive/scheduled Sessions `undefined`.
 */
export function resolveDefaultSessionApprovalProfileIdForSource(input: Readonly<{
  sourceKind: SessionOriginSourceKindV1;
  defaultApprovalProfileId?: string | null;
}>): string | null | undefined {
  if (input.defaultApprovalProfileId !== undefined) {
    return input.defaultApprovalProfileId;
  }
  if (isOutsideStartSourceKindV1(input.sourceKind)) {
    return EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID;
  }
  return undefined;
}
