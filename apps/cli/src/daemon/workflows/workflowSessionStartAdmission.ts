import { readSessionCopyAdmissionV1 } from '@happier-dev/protocol/workspaces/workspaceSyncAdmissionV1';
import { readSessionStartCopySourceV1 } from '@happier-dev/protocol/sessions/creation/sessionProjectFilesOpenV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { resolveWorkflowSessionProjectCopyPlacement, workflowRequesterMayCopyProject } from './workflowSessionProjectCopy';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import { workflowTriggerRequiresAsk } from './sessionStepAsk';
import { projectSessionSpawnNewActionInputV2, SessionSpawnNewInputV2Schema, SessionSpawnNewMachineActionInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { readWorkflowStartReviewedProfiles } from '@happier-dev/protocol/actions/executor/workflowRunApproval';
import { resolveWorkflowRunAdmittedLeafV1 } from '@happier-dev/protocol/workflows/workflowInvocationStructureV1';
import { resolveWorkflowAcceptedStepSelectionV1 } from '@happier-dev/protocol/workflows/workflowStepSelectionV1';
import { readWorkflowStepSessionCreationKey } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import type { WorkflowAcceptedOriginV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';

import { buildWorkflowActionContext, projectWorkflowSessionStartApprovalDefaults } from './workflowActionContext';
import type { StoredCredentials } from '@/persistence';
import type { WorkflowActionAdmission } from './workflowActionAdmission';
import { assertWorkflowSessionPrimaryTeam, resolveWorkflowSessionTeamAccess } from './workflowSessionStartup';
import { resolveWorkflowSessionLaunch } from './sessionStepLaunch';
import { projectWorkflowSessionAuthoring, projectWorkflowSessionConfiguration, resolveWorkflowSessionAuthoring } from './workflowSessionAuthoring';

async function resolveCommittedWorkflowSessionStep(admission: WorkflowActionAdmission) {
  const { sessionStartInvocation: invocation, revisions, accepted } = admission;
  if (!invocation) return null;
  const structure = await resolveWorkflowRunAdmittedLeafV1({
    ...accepted, invocation, revisions, readInvocation: admission.readInvocation, keyOfInvocation: row => row.index.id,
  });
  const frozen = structure?.materializedLeaf;
  if (structure?.leaf.kind !== 'step' || !frozen) return null;
  const step = structure.leaf;
  const selected = resolveWorkflowAcceptedStepSelectionV1(frozen, structure.frame.item?.value, structure.inputs);
  if (selected.executionTarget.kind !== 'session' || selected.unavailableEngine) return null;
  return { structure, step, frozen, selected };
}

function projectSessionRuntime(selected: NonNullable<Awaited<ReturnType<typeof resolveCommittedWorkflowSessionStep>>>['selected']) {
  // A concrete participant supplies its own spawn selection. Only a regular step
  // has literal Workflow environment values, as in the local startup recipe.
  if (selected.participant?.kind === 'model') return {};
  return {
    environmentVariables: selected.selection.environmentVariables,
    ...(selected.selection.connectedServices === null ? { connectedServices: null } : {}),
  };
}

/** Reopen private launch values for a detached replay of the exact signed Ask. */
export async function readWorkflowSessionStartRuntime(admission: WorkflowActionAdmission) {
  const resolved = await resolveCommittedWorkflowSessionStep(admission);
  return resolved ? projectSessionRuntime(resolved.selected) : null;
}

/** Home admits a fresh leaf. The receiving Account checks the committed placement it alone can open. */
export async function readWorkflowSessionStartAdmission(input: Readonly<{
  admission: WorkflowActionAdmission;
  context: ActionExecutorContext;
  openedInput: unknown;
  machineId: string;
  teamRead: Readonly<{ credentials: StoredCredentials; serverId: string; serverHttpBaseUrl: string }>;
}>) {
  const { admission, context } = input;
  const binding = context.externalActionExecutionAuthorization?.binding;
  const leaf = binding?.workflowActionOrigin?.sessionStartLeaf;
  const publisher = binding?.workflowSessionStartAdmission;
  const invocation = admission.sessionStartInvocation;
  const opened = SessionSpawnNewMachineActionInputV2Schema.safeParse(input.openedInput);
  const workspace = invocation?.progress.workspace;
  if (!binding || !leaf || !publisher || !invocation || leaf.invocationId !== invocation.index.id
    || !workspace?.descriptor || admission.run.ownerAccountId !== binding.accountId
    || invocation.progress.blockKind !== 'step' || !opened.success) return null;
  const { descriptor, sessionCreationKey, poolWorkerStart } = workspace;
  const spawn = opened.data;
  const directory = spawn.directory;
  if (binding.target.kind !== 'machine' || binding.target.machineId !== input.machineId
    || descriptor.machineId !== input.machineId || spawn.executionTarget?.machineId !== descriptor.machineId
    || spawn.executionTarget.serverId !== binding.serverIdentityId
    || sessionCreationKey !== readWorkflowStepSessionCreationKey(admission.run.id, leaf.invocationId)
    || spawn.creationKey !== sessionCreationKey || context.actionRequestId !== sessionCreationKey
    || !directory || (directory.kind !== 'managed' && (directory.kind !== 'path' || directory.path !== descriptor.directory))) return null;

  const copyAdmission = readSessionCopyAdmissionV1(binding);
  const copy = readSessionStartCopySourceV1(spawn, sessionCreationKey);
  if (copy || copyAdmission) {
    const { project, sessionPlacement, projectFiles } = admission.accepted.workspaceTarget;
    const expected = resolveWorkflowSessionProjectCopyPlacement({
      project, placement: sessionPlacement, projectFiles, leadMachineId: publisher.publisherMachineId,
      target: spawn.executionTarget,
    });
    if (!workflowRequesterMayCopyProject(admission.accepted.authorization)
      || !expected || !copy || !copyAdmission || directory.kind !== 'managed'
      || copy.source.workspaceId !== copyAdmission.sourceWorkspaceRefId
      || !sameStrictJsonValue(expected, spawn.sessionPlacement)) return null;
  }

  const resolved = await resolveCommittedWorkflowSessionStep(admission);
  if (!resolved) return null;
  const { structure, step, frozen, selected } = resolved;
  const launch = selected.participant?.kind === 'model'
    ? resolveWorkflowSessionLaunch({ launch: selected.participant.launch, selection: selected.selection, workspace: descriptor })
    : undefined;
  const authoring = resolveWorkflowSessionAuthoring({
    authoredSelection: selected.selection, launch, ...(step.decisionMode !== undefined ? { tools: [] } : {}),
  });
  const { chosenSelection, sessionChoices } = authoring;
  assertWorkflowSessionPrimaryTeam(admission.sessionStartVisibleTeamId, sessionChoices.primaryTeamId);
  const teamAccess = await resolveWorkflowSessionTeamAccess({
    ...input.teamRead,
    visibleTeamId: admission.sessionStartVisibleTeamId,
    primaryTeamId: sessionChoices.primaryTeamId,
    signal: context.signal,
  });
  const { environmentVariables: _privateEnvironment, ...spawnChoices } = projectWorkflowSessionAuthoring(chosenSelection);
  const configuration = projectWorkflowSessionConfiguration(authoring);
  const role = selected.role;
  const discussionId = launch && admission.accepted.origin?.discussion?.discussion.discussionId;
  // Only the signed placement, display title and ordinary observation choice
  // come from the request. The accepted Run owns every launch choice.
  const projected = SessionSpawnNewInputV2Schema.safeParse({
    ...launch, ...sessionChoices, ...spawnChoices, ...teamAccess,
    executionTarget: spawn.executionTarget, directory, creationKey: sessionCreationKey,
    ...(copy ? { sessionPlacement: spawn.sessionPlacement } : {}),
    ...(poolWorkerStart ? { poolWorkerStart } : {}),
    ...(configuration ? { configuration } : {}),
    ...(chosenSelection.acpSessionModeId ? { agentModeId: chosenSelection.acpSessionModeId } : {}),
    ...(role ? { roleId: role.roleId } : {}),
    ...(discussionId ? { discussionParticipant: { discussionId, participantSlotId: sessionCreationKey } } : {}),
    ...(selected.initialTriggers?.length ? { initialTriggers: selected.initialTriggers } : {}),
    ...(spawn.title && !sessionChoices.title ? { title: spawn.title } : {}),
    ...(spawn.observeSessionCommit ? { observeSessionCommit: spawn.observeSessionCommit } : {}),
  });
  if (!projected.success) return null;
  const accepted = admission.accepted;
  const ownerOrigin = publisher.requesterOwnsPublisher ? accepted.origin : undefined;
  const invokingPolicy = accepted.origin?.actionPolicy;
  const inheritedPolicy: WorkflowAcceptedOriginV1 | undefined = invokingPolicy ? {
    kind: 'direct',
    actionPolicy: {
      authority: 'account_automation',
      approvalProfileId: invokingPolicy.approvalProfileId,
      approvalProfileSource: invokingPolicy.approvalProfileSource,
      approvalProfileTeamOrGroupDerived: invokingPolicy.approvalProfileTeamOrGroupDerived,
    },
  } : undefined;
  const automation = admission.run.origin.kind === 'automation' ? admission.run.origin : undefined;
  const approvalProfileId = chosenSelection.approvalProfileId;
  const startup = buildWorkflowActionContext({
    runId: admission.run.id, source: structure.inserted ? undefined : accepted.source,
    sourceKey: structure.sourceKey, agentEdited: structure.agentEdited,
    frozenChildrenSavedBy: accepted.frozenChildrenSavedBy, invocationRecordId: leaf.invocationId,
    workDepth: accepted.workDepth, authorization: accepted.authorization, workspace: descriptor,
    origin: ownerOrigin ?? inheritedPolicy, sessionStartup: true, automationId: automation?.automationId,
    automationCause: automation?.cause, workflowApprovalProfileSource: frozen.approvalProfileSource,
    startReviewedProfile: publisher.requesterOwnsPublisher
      ? readWorkflowStartReviewedProfiles(accepted)?.get(structure.leaf.id) : undefined,
    approvalProfileId,
  });
  return {
    input: projectSessionSpawnNewActionInputV2(projected.data),
    context: {
      surface: startup.surface,
      authority: startup.authority,
      actionCaller: startup.actionCaller,
      approvalProfileId: startup.approvalProfileId,
      // A foreign publisher can choose a profile in the stored Run, but it can only tighten the requester’s policy.
      approvalProfileTeamOrGroupDerived: !publisher.requesterOwnsPublisher || startup.approvalProfileTeamOrGroupDerived,
      approvalProfileChange: startup.approvalProfileChange,
      workflowStartReviewedApprovalProfile: startup.workflowStartReviewedApprovalProfile,
      workflowApprovalProfileSource: startup.workflowApprovalProfileSource,
      workflowTriggerAsk: workflowTriggerRequiresAsk(accepted.origin, automation?.cause) ? true : undefined,
      workflowSessionInput: startup.workflowSessionInput,
      workflowAutomationCause: startup.workflowAutomationCause,
      sessionAttentionProjectId: startup.sessionAttentionProjectId,
      callerPermissionMode: startup.callerPermissionMode,
      executionRunWorkflowRunId: admission.run.id,
      executionRunTargetMachineId: descriptor.machineId,
      agentStartWorkDepth: accepted.workDepth + 1,
      workflowSessionStartDirectory: descriptor.directory,
      workflowSessionStartRuntime: projectSessionRuntime(selected),
      ...(startup.actionRequestAttributionV1 ? { actionRequestAttributionV1: startup.actionRequestAttributionV1 } : {}),
      ...(chosenSelection.profileId && selected.selection.profileId === chosenSelection.profileId && selected.selection.profileRevision
        ? { admittedWorkflowSessionPreset: { profileId: chosenSelection.profileId, revision: selected.selection.profileRevision } } : {}),
      ...(selected.admittedPresetSecretBindingsV1 ? { admittedPresetSecretBindingsV1: selected.admittedPresetSecretBindingsV1 } : {}),
      ...(role ? { admittedSessionRolesV1: { overrides: {}, sessionRoles: { [role.roleId]: role }, notes: '', roleId: role.roleId } } : {}),
      ...projectWorkflowSessionStartApprovalDefaults({
        context: startup, approvalProfileId, automationCause: automation?.cause, startedBy: accepted.startedBy,
      }),
    } satisfies ActionExecutorContext,
  };
}
