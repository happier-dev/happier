import { randomUUID } from 'node:crypto';

import type { ExternalActionExecutionAuthorizationBindingV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { HostReviewedChildPortV1 } from '@happier-dev/protocol/actions/executor/types';
import { WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { isResolvedSessionProjectFilesV1 } from '@happier-dev/protocol/machines/machineIsolationV1';
import type { SessionExecutionTargetV1 } from '@happier-dev/protocol/sessions/creation/sessionExecutionTargetV1';
import type { SessionProjectFilesV1 } from '@happier-dev/protocol/sessions/creation/sessionPlacementSelectionV1';
import { WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { isPluginError } from '@happier-dev/cli-common/plugins/errors';
import { SCM_OPERATION_ERROR_CODES } from '@happier-dev/protocol/scm/operationError';
import { WORKFLOW_REPOSITORY_SIGN_IN_REQUIRED_V1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import type { buildSessionRepositoryCloneRequest, prepareEnrolledSessionProjectFiles as ProjectFilesOpener } from '@/session/creation/prepareEnrolledSessionProjectFiles';

export function workflowRunRepositoryFiles(projectFiles: SessionProjectFilesV1 | undefined) {
  return projectFiles?.kind === 'git_clone' && isResolvedSessionProjectFilesV1(projectFiles) ? projectFiles : undefined;
}

/** The editor's signed machine projection carries the Pool's repository choice. */
export function readDirectWorkflowPoolRepository(binding: ExternalActionExecutionAuthorizationBindingV1 | undefined) {
  if (binding?.actionId !== WORKFLOW_RUN_START_ACTION_ID_V1 || binding.managedContinuation
    || binding.target.kind !== 'machine' || binding.target.machineId !== binding.machineId) return undefined;
  const project = binding.target.project;
  if (project?.machineId !== binding.machineId || project.directory !== WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1
    || project.workspaceRefId || project.sessionPlacement?.kind !== 'machine'
    || project.sessionPlacement.target.machineId !== binding.machineId || project.sessionPlacement.configuredSandbox) return undefined;
  const projectFiles = workflowRunRepositoryFiles(project.sessionPlacement.projectFiles);
  return projectFiles ? { projectFiles, executionTarget: { serverId: binding.serverIdentityId, machineId: binding.machineId } } : undefined;
}

export type EnrolledWorkflowRepositoryClone = (
  request: ReturnType<typeof buildSessionRepositoryCloneRequest>,
  signal: AbortSignal,
) => Promise<{ directory: string }>;

/** Open the chosen repository once before accepting the Run's workspace. */
export async function prepareWorkflowRunRepository(input: Readonly<{
  projectFiles: NonNullable<ReturnType<typeof workflowRunRepositoryFiles>>;
  executionTarget: SessionExecutionTargetV1;
  runId: string;
  attempt?: number;
}> & (
  { invokeReviewedChild: HostReviewedChildPortV1['invoke']; signal?: AbortSignal }
  | { cloneEnrolledRepository: EnrolledWorkflowRepositoryClone; signal: AbortSignal }
)): ReturnType<typeof ProjectFilesOpener> {
  const [{ buildSessionRepositoryCloneRequest, prepareEnrolledSessionProjectFiles }, { createManagedSessionDirectories }] = await Promise.all([
    import('@/session/creation/prepareEnrolledSessionProjectFiles'),
    import('@/session/creation/managedSessionDirectories'),
  ]);
  const sessionCreationTag = JSON.stringify(['workflow-project-files', input.runId, input.attempt ?? randomUUID()]);
  const { directory } = createManagedSessionDirectories().prepareForCreation({ sessionCreationTag });
  if ('invokeReviewedChild' in input) {
    return await prepareEnrolledSessionProjectFiles({ ...input, targetDirectory: directory });
  }
  try {
    const request = buildSessionRepositoryCloneRequest(input.projectFiles, input.executionTarget, directory);
    const opened = await input.cloneEnrolledRepository(request, input.signal);
    return { ok: true, directory: opened.directory };
  } catch (error) {
    input.signal.throwIfAborted();
    if (!isPluginError(error)) throw error;
    const errorCode = error.code === SCM_OPERATION_ERROR_CODES.REMOTE_AUTH_REQUIRED
      ? WORKFLOW_REPOSITORY_SIGN_IN_REQUIRED_V1 : error.code;
    return { ok: false, errorCode, error: error.message };
  }
}
