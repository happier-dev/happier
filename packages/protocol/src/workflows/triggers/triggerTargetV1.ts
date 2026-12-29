import { WORKSPACE_FILE_UNSUPPORTED } from '../../workspaces/manifestSchema.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { parseWorkflowDefinitionRefV1, WorkflowAutomationDefinitionRefV1StringSchema } from '../workflowDefinitionRefV1.js';
import { WORKFLOW_OPERATION_ERROR_CODES_V1 } from '../workflowOperationErrorCodeV1.js';
import type { TriggerTargetV1 } from './triggerTargetSchemaV1.js';
import { WORKFLOW_PROJECT_FILES_COPY_REFUSALS_V1 } from '../workflowWorkspaceV1.js';
import { AutomationStoredWorkflowDefinitionV2ReadSchema } from '../../automations/automationWorkflowRecipeSchemaV2.js';
import type { ArtifactOwnerV1 } from '../../artifacts/artifactOwnerV1.js';

export { TriggerTargetV1Schema, type TriggerTargetV1 } from './triggerTargetSchemaV1.js';

export function isKeepGoingTriggerTargetV1(target: TriggerTargetV1 | undefined): boolean {
  return target?.kind === 'workflow' && target.ref === 'builtin:keep-going';
}

export const WORKFLOW_TRIGGER_TARGET_SAVE_REQUIRED_V1 = 'workflow_trigger_target_save_required';
/** The event didn't pass the trigger's own filter, for example a push to another branch. The Run ends as skipped. */
export const WORKFLOW_START_FILTERED_V1 = 'filtered';
/** All that a computer without the Account's keys may tell the Home about a start it refused. */
export const WorkflowStartRefusalCodeV1Schema = lazyZodSchema(() => z.enum([
  ...WORKFLOW_OPERATION_ERROR_CODES_V1,
  WORKFLOW_TRIGGER_TARGET_SAVE_REQUIRED_V1,
  WORKSPACE_FILE_UNSUPPORTED,
  ...WORKFLOW_PROJECT_FILES_COPY_REFUSALS_V1,
]));
/** Failure phase of a Trigger saved by an Environment's Previews settings; it is saved again from there. */
export const WORKFLOW_TRIGGER_PREVIEW_SOURCE_PHASE_V1 = 'workflow.trigger_admission.preview_source';

export type ReadTriggerTargetV1Result =
  | Readonly<{ kind: 'available'; target: TriggerTargetV1; expectedOwner?: ArtifactOwnerV1 }>
  | Readonly<{ kind: 'unavailable'; code: 'source_unavailable' | typeof WORKFLOW_TRIGGER_TARGET_SAVE_REQUIRED_V1 }>;

export type ReadTriggerPresetV1Result =
  | Readonly<{ kind: 'available'; expectedOwner: ArtifactOwnerV1 }>
  | Extract<ReadTriggerTargetV1Result, { kind: 'unavailable' }>;

/** The sealed payload chooses the Preset. A start without a person uses this exact one, from this owner. */
export function readTriggerPresetV1(
  openedPayload: unknown,
  selected: Readonly<{ homeId: string; presetId: string }>,
): ReadTriggerPresetV1Result {
  const payload = AutomationStoredWorkflowDefinitionV2ReadSchema.safeParse(openedPayload);
  const placement = payload.success ? payload.data.workspace?.sessionPlacement : undefined;
  if (placement?.kind !== 'preset' || placement.homeId !== selected.homeId || placement.presetId !== selected.presetId) {
    return { kind: 'unavailable', code: 'source_unavailable' };
  }
  const binding = payload.data?.presetTarget;
  return binding?.homeId === placement.homeId && binding.presetId === placement.presetId
    ? { kind: 'available', expectedOwner: binding.owner }
    : { kind: 'unavailable', code: WORKFLOW_TRIGGER_TARGET_SAVE_REQUIRED_V1 };
}

/** The sealed payload chooses the target. An editor may reopen a retained row for an explicit save. */
export function readTriggerTargetV1(
  automation: Readonly<{ workflowDefinitionId?: string | null; scopeSessionId?: string | null }>,
  openedPayload: unknown,
  options?: Readonly<{ forEditing: true }>,
): ReadTriggerTargetV1Result {
  const payload = AutomationStoredWorkflowDefinitionV2ReadSchema.safeParse(openedPayload);
  if (!payload.success || (payload.data.onComplete !== undefined && !automation.scopeSessionId)
    || (payload.data.scopeSessionId !== undefined && payload.data.scopeSessionId !== automation.scopeSessionId)) {
    return { kind: 'unavailable', code: 'source_unavailable' };
  }
  const ref = automation.workflowDefinitionId;
  const inlineDefinition = payload.data.inlineDefinition;
  const binding = payload.data.workflowTarget;
  const selection = payload.data.testSelection === undefined ? {} : { testSelection: payload.data.testSelection };
  if (ref !== null && ref !== undefined) {
    if (inlineDefinition !== undefined || !WorkflowAutomationDefinitionRefV1StringSchema.safeParse(ref).success) {
      return { kind: 'unavailable', code: 'source_unavailable' };
    }
    if (!binding) return options?.forEditing
      ? { kind: 'available', target: { kind: 'workflow', ref, ...selection } }
      : { kind: 'unavailable', code: WORKFLOW_TRIGGER_TARGET_SAVE_REQUIRED_V1 };
    if (binding.workflowDefinitionId !== ref || (binding.owner !== null) !== (parseWorkflowDefinitionRefV1(ref)?.kind === 'artifact')) {
      return { kind: 'unavailable', code: 'source_unavailable' };
    }
    return { kind: 'available', target: { kind: 'workflow', ref, ...selection },
      ...(binding.owner ? { expectedOwner: binding.owner } : {}) };
  }
  return inlineDefinition === undefined || binding !== undefined || payload.data.visibleTeamId != null
    ? { kind: 'unavailable', code: 'source_unavailable' }
    : { kind: 'available', target: { kind: 'inline', definition: inlineDefinition, ...selection } };
}
