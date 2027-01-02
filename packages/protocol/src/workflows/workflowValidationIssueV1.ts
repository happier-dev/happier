import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

export const LEGACY_RUN_WHEN_MANUAL_MIGRATION_V1 = 'legacy_run_when_requires_manual_migration';
const LEGACY_WORKFLOW_RUN_WHEN_ISSUE_CODES_V1 = [
  'legacy_run_when_requires_save',
  LEGACY_RUN_WHEN_MANUAL_MIGRATION_V1,
] as const;

export const WORKFLOW_VALIDATION_ISSUE_CODES = [
  'invalid_version',
  'unknown_field',
  'invalid_id',
  'duplicate_id',
  'missing_reference',
  'referenced_step_did_not_run',
  'invalid_reference_scope',
  'invalid_input',
  'missing_required_input',
  'invalid_result_contract',
  'invalid_condition',
  'invalid_repetition',
  'invalid_max_concurrent',
  'one_at_a_time_outside_parallel',
  'provisional_result_with_review',
  'unsupported_persisted_attachment',
  'conversation_workspace_mismatch',
  'target_unavailable',
  ...LEGACY_WORKFLOW_RUN_WHEN_ISSUE_CODES_V1,
] as const;
export type WorkflowValidationIssueCode = (typeof WORKFLOW_VALIDATION_ISSUE_CODES)[number];

export const WorkflowValidationIssueV1Schema = lazyZodSchema(() => z.strictObject({
  code: z.enum(WORKFLOW_VALIDATION_ISSUE_CODES),
  path: z.string(), message: z.string(), blockId: z.optional(z.string()),
  severity: z.enum(['error', 'warning']),
}));

export const WorkflowDefinitionEditabilityV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('read_only'),
  issue: z.strictObject({ ...WorkflowValidationIssueV1Schema.shape,
    code: z.enum(LEGACY_WORKFLOW_RUN_WHEN_ISSUE_CODES_V1),
    blockId: z.string(), severity: z.literal('error'),
  }),
}));
export type WorkflowDefinitionEditabilityV1 = z.infer<typeof WorkflowDefinitionEditabilityV1Schema>;

export type WorkflowValidationIssue = Readonly<{
  code: WorkflowValidationIssueCode;
  /** JSON-pointer-like location of the exact block or field, e.g. `/blocks/1/input/0`. */
  path: string;
  message: string;
  blockId?: string;
  severity: 'error' | 'warning';
}>;

/** Names the step whose Agent differs from the one that already has the conversation they share. */
export function isWorkflowConversationAgentIssueV1(issue: Readonly<{ code: string; path: unknown }>): boolean {
  return issue.code === 'conversation_workspace_mismatch' && typeof issue.path === 'string' && issue.path.endsWith('/execution/agentTarget');
}

/** Project field names from validation pointers without retaining their values. */
export function listWorkflowActionInputIssueFieldsV1(pointers: readonly string[], scope: 'workflow' | 'action'): string[] {
  const fieldPath = scope === 'workflow' ? /^\/blocks\/[^/]+\/input\/([^/]+)/ : /^\/([^/]+)/;
  const fields = new Set<string>();
  for (const pointer of pointers) {
    const field = fieldPath.exec(pointer)?.[1];
    if (field !== undefined) fields.add(field.replace(/~1/g, '/').replace(/~0/g, '~'));
  }
  return [...fields];
}
