import { readWorkflowRunRequesterStartV1, type WorkflowAcceptedAuthorizationV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { namesMachineHomeFolderV1, projectSessionStartCopyScopeV1, type SessionStartCopySourceV1 } from '@happier-dev/protocol/sessions/creation/sessionProjectFilesOpenV1';
import { readWorkflowStepSessionCreationKey } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import type { WorkflowInvocationBindingRowV1 } from '@happier-dev/protocol/workflows/workflowInvocationStructureV1';
import { readSessionPlacementProjectFilesV1, type SessionPlacementSelectionV1, type SessionProjectFilesV1 } from '@happier-dev/protocol/sessions/creation/sessionPlacementSelectionV1';
import type { SessionExecutionTargetV1 } from '@happier-dev/protocol/sessions/creation/sessionExecutionTargetV1';
import { isActiveWorkflowSessionStartLifecycleV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

export type WorkflowSessionCopySourceRequest = Readonly<{
  accountId: string;
  runId: string;
  invocationId: string;
  requestId: string;
  scope: SessionStartCopySourceV1;
}>;

export type AdmitWorkflowSessionCopySource = (request: WorkflowSessionCopySourceRequest) => Readonly<{ signal?: AbortSignal }> | undefined;

export function workflowRequesterMayCopyProject(authorization: WorkflowAcceptedAuthorizationV1): boolean {
  return authorization.principal.kind !== 'api' && readWorkflowRunRequesterStartV1(authorization) === undefined;
}

export function resolveWorkflowSessionProjectCopyPlacement(input: Readonly<{
  project?: Readonly<{ machineId: string; directory: string }>;
  placement?: SessionPlacementSelectionV1;
  projectFiles?: SessionProjectFilesV1;
  leadMachineId: string;
  target: SessionExecutionTargetV1;
}>) {
  const { project, placement, leadMachineId, target } = input;
  if (!project || project.machineId !== leadMachineId || target.machineId === leadMachineId
    || namesMachineHomeFolderV1(project.directory)
    || (placement && (placement.kind !== 'machine' || placement.configuredSandbox))) return undefined;
  const { projectFiles, projectFilesSource } = readSessionPlacementProjectFilesV1(placement, input.projectFiles);
  if (projectFiles?.kind !== 'copy_once') return undefined;
  if (projectFilesSource && ('workspace' in projectFilesSource
    || projectFilesSource.target.machineId !== leadMachineId || projectFilesSource.target.serverId !== target.serverId
    || projectFilesSource.directory !== project.directory)) return undefined;
  return { kind: 'machine', target, projectFiles,
    projectFilesSource: { target: { serverId: target.serverId, machineId: leadMachineId }, directory: project.directory },
  } as const;
}

/** The committed leaf owns the chosen receiver. The accepted Run owns the folder and copy policy. */
export function matchesCommittedWorkflowSessionCopySource(input: Readonly<{
  request: WorkflowSessionCopySourceRequest;
  invocation?: WorkflowInvocationBindingRowV1;
  placement: NonNullable<ReturnType<typeof resolveWorkflowSessionProjectCopyPlacement>>;
}>): boolean {
  const { invocation, request, placement } = input;
  const workspace = invocation?.progress.workspace;
  if (!invocation || invocation.index.runId !== request.runId || invocation.index.id !== request.invocationId
    || invocation.progress.blockKind !== 'step' || !isActiveWorkflowSessionStartLifecycleV1(invocation.index.lifecycle)
    || workspace?.descriptor?.machineId !== placement.target.machineId
    || workspace.sessionCreationKey !== request.requestId
    || request.requestId !== readWorkflowStepSessionCreationKey(request.runId, request.invocationId)) return false;
  const expected = projectSessionStartCopyScopeV1(placement, request.requestId, workspace.sessionCreationKey);
  return expected !== null && sameStrictJsonValue(expected, request.scope);
}
