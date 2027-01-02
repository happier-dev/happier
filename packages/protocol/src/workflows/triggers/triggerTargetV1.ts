import { HOME_VIEW_CHECK_BINDING_MISMATCH_V1 } from '../../dataViews/homeViewCheckV1.js';
import { MACHINE_OWNER_SHARE_REQUIRED } from '../../machines/machineAccessV1.js';
import { WORKSPACE_FILE_UNSUPPORTED } from '../../workspaces/manifestSchema.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { isRepositoryWorkflowBindingV1, parseWorkflowDefinitionRefV1, PRIVATE_REPOSITORY_WORKFLOW_BINDING_V1,
  WORKFLOW_REPOSITORY_SCHEDULE_REQUIRED_V1, WORKFLOW_REPOSITORY_CHECKOUT_REQUIRED_V1,
  WORKFLOW_REPOSITORY_SIGN_IN_REQUIRED_V1 } from '../workflowDefinitionRefV1.js';
import { WORKFLOW_OPERATION_ERROR_CODES_V1 } from '../workflowOperationErrorCodeV1.js';
import type { TriggerTargetV1 } from './triggerTargetSchemaV1.js';
import { WORKFLOW_PROJECT_FILES_COPY_REFUSALS_V1, type WorkflowRunsOnTargetV1 } from '../workflowWorkspaceV1.js';
import { AutomationStoredWorkflowDefinitionV2ReadSchema } from '../../automations/automationWorkflowRecipeSchemaV2.js';
import { readManagedGithubRepositoryEventV1 } from '../../automations/automationEventSetupResultV1.js';
import type { ArtifactOwnerV1 } from '../../artifacts/artifactOwnerV1.js';
import { getPathRemainderWithinBase } from '../../sessions/control/handoff/workspaceTransferSourcePathSafety.js';
import { isManagedWorkspaceRefV2, type WorkspaceRefV1 } from '../../workspaces/workspaceRefV1.js';
import { projectWorkspaceRefV1, resolveProjectCheckoutOnMachineV1, resolveWorkspaceRefV1,
  resolveWorkspaceSubpathV1 } from '../../workspaces/workspaceRefResolutionV1.js';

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
  WORKFLOW_REPOSITORY_SCHEDULE_REQUIRED_V1,
  WORKFLOW_REPOSITORY_CHECKOUT_REQUIRED_V1,
  WORKFLOW_REPOSITORY_SIGN_IN_REQUIRED_V1,
  WORKSPACE_FILE_UNSUPPORTED,
  HOME_VIEW_CHECK_BINDING_MISMATCH_V1,
  MACHINE_OWNER_SHARE_REQUIRED,
  ...WORKFLOW_PROJECT_FILES_COPY_REFUSALS_V1,
]));

export function readRepositoryWorkflowTriggerKindRefusalV1(
  workflow: string | null,
  trigger: Readonly<{ kind?: string; eventRef?: Readonly<{ pluginId: string; localId: string }> }> | undefined,
) {
  if (!isRepositoryWorkflowBindingV1(workflow) || trigger?.kind === 'schedule') return null;
  if (trigger?.kind === 'pluginEvent' && trigger.eventRef
    && readManagedGithubRepositoryEventV1(trigger.eventRef) === 'pull_request') return null;
  return WORKFLOW_REPOSITORY_SCHEDULE_REQUIRED_V1;
}

/** A file trigger runs in an existing checkout, with no different source of Project files. */
export function usesExistingRepositoryWorkflowCheckoutV1(project: Readonly<{
  machineId?: string; workspaceRefId?: string; sessionPlacement?: WorkflowRunsOnTargetV1['sessionPlacement'];
}> | undefined): boolean {
  if (!project?.workspaceRefId) return false;
  const placement = project.sessionPlacement;
  return placement === undefined || (placement.kind === 'machine' && placement.target.machineId === project.machineId
    && placement.configuredSandbox === undefined && placement.projectFilesSource === undefined
    && (placement.projectFiles === undefined || placement.projectFiles.kind === 'none'));
}
/**
 * Use the claiming computer's checkout of the saved Project. Repository Workflows always need an
 * existing checkout. Other Workflows keep their workspace unless it names another computer's checkout.
 */
export function resolveScheduledRepositoryWorkflowCheckoutV1(
  refs: readonly WorkspaceRefV1[],
  workspace: Readonly<{ directory: string; workspaceRefId?: string; sessionPlacement?: WorkflowRunsOnTargetV1['sessionPlacement'] }> | undefined,
  target: Readonly<{ serverId: string; machineId: string }>,
  options: Readonly<{ repositoryWorkflow: boolean }> = { repositoryWorkflow: true },
) {
  const unchanged = options.repositoryWorkflow ? null : workspace ?? null;
  if (!workspace?.workspaceRefId) return unchanged;
  const source = resolveWorkspaceRefV1(refs, { serverId: target.serverId, id: workspace.workspaceRefId });
  if (source.kind !== 'resolved' || isManagedWorkspaceRefV2(source.ref)
    || !usesExistingRepositoryWorkflowCheckoutV1({ ...workspace, machineId: source.ref.machineId })) return unchanged;
  if (source.ref.machineId === target.machineId) return workspace;

  const sourceDirectory = resolveWorkspaceSubpathV1(source.ref.rootPath, workspace.directory);
  if (!sourceDirectory.ok) return unchanged;
  const relative = getPathRemainderWithinBase(sourceDirectory.path, source.ref.rootPath);
  if (relative === null) return unchanged;
  const checkout = resolveProjectCheckoutOnMachineV1(refs, projectWorkspaceRefV1(source.ref), target.machineId);
  if (checkout.kind !== 'resolved') return null;
  const directory = resolveWorkspaceSubpathV1(checkout.ref.rootPath, relative || '.');
  if (!directory.ok) return null;

  const placement = workspace.sessionPlacement;
  return { ...workspace, directory: directory.path, workspaceRefId: checkout.ref.id,
    ...(placement?.kind === 'machine' ? { sessionPlacement: { ...placement, target: { ...placement.target, ...target } } } : {}) };
}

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
  if (ref === PRIVATE_REPOSITORY_WORKFLOW_BINDING_V1) {
    return inlineDefinition === undefined && binding?.owner === null
      && parseWorkflowDefinitionRefV1(binding.workflowDefinitionId)?.kind === 'repo'
      ? { kind: 'available', target: { kind: 'workflow', ref: binding.workflowDefinitionId, ...selection } }
      : { kind: 'unavailable', code: 'source_unavailable' };
  }
  if (ref !== null && ref !== undefined) {
    const parsedRef = parseWorkflowDefinitionRefV1(ref);
    if (inlineDefinition !== undefined || !parsedRef) {
      return { kind: 'unavailable', code: 'source_unavailable' };
    }
    if (!binding) return options?.forEditing
      ? { kind: 'available', target: { kind: 'workflow', ref, ...selection } }
      : { kind: 'unavailable', code: WORKFLOW_TRIGGER_TARGET_SAVE_REQUIRED_V1 };
    if (binding.workflowDefinitionId !== ref || (binding.owner !== null) !== (parsedRef.kind === 'artifact')) {
      return { kind: 'unavailable', code: 'source_unavailable' };
    }
    return { kind: 'available', target: { kind: 'workflow', ref, ...selection },
      ...(binding.owner ? { expectedOwner: binding.owner } : {}) };
  }
  return inlineDefinition === undefined || binding !== undefined || payload.data.visibleTeamId != null
    ? { kind: 'unavailable', code: 'source_unavailable' }
    : { kind: 'available', target: { kind: 'inline', definition: inlineDefinition, ...selection } };
}
