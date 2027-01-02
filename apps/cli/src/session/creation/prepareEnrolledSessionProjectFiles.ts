import type { ActionExecuteFailure, HostReviewedChildPortV1 } from '@happier-dev/protocol/actions/executor/types';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { OpenProjectInputV1Schema,
  projectOpenProjectRefusalV1, type OpenProjectResultV1, type OpenProjectInputV1 } from '@happier-dev/protocol/projects/openProjectV1';
import { invokeReviewedProjectOpen } from '@/workspaces/activation/invokeReviewedProjectOpen';
import { buildSessionProjectFilesSourceOpenInputV1, needsEnrolledSessionProjectFilesOpenV1,
  SESSION_PROJECT_FILES_OPEN_CHILDREN_V1, type SessionStartCopySourceV1 } from '@happier-dev/protocol/sessions/creation/sessionProjectFilesOpenV1';
import type { SessionExecutionTargetV1 } from '@happier-dev/protocol/sessions/creation/sessionExecutionTargetV1';
import { readSessionPlacementProjectFilesV1, type SessionManagedTargetPlacementV1, type SessionPlacementSelectionV1, type SessionProjectFilesV1 } from '@happier-dev/protocol/sessions/creation/sessionPlacementSelectionV1';
import { createDefaultWorkspaceContentPolicyV1, createWorkspaceContentPolicyForTransfer } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { buildWorkspaceSyncMaterializationOpenInputV1 } from '@happier-dev/protocol/workspaces/workspaceSyncAdmissionV1';
import { isManagedWorkspaceRefV2, type ManagedWorkspaceRefV2, type WorkspaceAddressV2 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import type { SessionProjectFilesOriginV1, SessionManagedGitCheckoutV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { readScmHostingRepositoryIdentity } from '@happier-dev/protocol/scm/hostingRepositoryIdentity';
import { PROJECT_FILES_CLONE_SOURCE_UNAVAILABLE } from '@happier-dev/protocol/workflows/workflowOperationErrorCodeV1';

import { canonicalAbsolutePathsEqual, expandHomeDirPath, resolveHomeDirFromEnvironment } from '@/utils/path/expandHomeDirPath';
import type { SessionDirectoryIntentV1 } from '@happier-dev/protocol/sessions/creation/sessionDirectoryIntentV1';
import type { ScmRepositoryCloneSourceV1 } from '@happier-dev/protocol/scm/repositoryClone';
import { isResolvedSessionProjectFilesV1, type ResolvedSessionProjectFilesV1 } from '@happier-dev/protocol/machines/machineIsolationV1';

export type EnrolledSessionProjectFiles = Readonly<{
  ok: true;
  directory: string;
  projectFiles?: ResolvedSessionProjectFilesV1;
  workspace?: WorkspaceAddressV2;
  sourceWorkspace?: WorkspaceAddressV2;
  projectFilesOrigin?: SessionProjectFilesOriginV1;
  managedGitCheckout?: SessionManagedGitCheckoutV1;
}> | ActionExecuteFailure;

export async function prepareSessionProjectFilesSource(input: Readonly<{
  placement?: SessionPlacementSelectionV1;
  cloneSource?: true;
  invokeReviewedChild?: HostReviewedChildPortV1['invoke'];
  signal?: AbortSignal;
}>): Promise<Readonly<{ ok: true; sourceWorkspace: WorkspaceAddressV2; directory: string; cloneSource?: ScmRepositoryCloneSourceV1; noRepository?: true }> | ActionExecuteFailure> {
  const request = input.placement ? buildSessionProjectFilesSourceOpenInputV1(input.placement) : null;
  if (!request) return { ok: false, errorCode: 'source_unavailable', error: 'source_unavailable' };
  const result = await invokeReviewedProjectOpen({ request: { ...request, ...(input.cloneSource ? { cloneSource: true as const } : {}) }, role: SESSION_PROJECT_FILES_OPEN_CHILDREN_V1.source.role,
    invokeReviewedChild: input.invokeReviewedChild, signal: input.signal });
  if (!result.ok) return result;
  return { ok: true, sourceWorkspace: result.opened.workspace, directory: result.opened.directory,
    ...(result.opened.cloneSource ? { cloneSource: result.opened.cloneSource } : {}),
    ...(result.opened.noRepository ? { noRepository: true as const } : {}) };
}

/** Resolve authored folder defaults once, before destination credentials or materialization. */
export async function resolveSessionProjectFiles(input: Readonly<{
  projectFiles: SessionProjectFilesV1;
  placement?: SessionPlacementSelectionV1;
  /** The folder the start names on this Machine. */
  directory?: SessionDirectoryIntentV1;
  /** A Run's admitted Project Machine supplies the folder when there is no captured Session placement. */
  sourceTarget?: SessionExecutionTargetV1;
  invokeReviewedChild?: HostReviewedChildPortV1['invoke'];
  signal?: AbortSignal;
}>): Promise<Readonly<{ ok: true; projectFiles: ResolvedSessionProjectFilesV1 }> | ActionExecuteFailure> {
  const choice = input.projectFiles;
  if (isResolvedSessionProjectFilesV1(choice)) return { ok: true, projectFiles: choice };
  // A clone that names no repository takes the chosen folder's own. Without a chosen folder there is nothing to bring;
  // the home folder is only where work starts.
  if (!choice.source && !readSessionPlacementProjectFilesV1(input.placement).projectFilesSource && (input.directory?.kind !== 'path'
    || canonicalAbsolutePathsEqual(expandHomeDirPath(input.directory.path), resolveHomeDirFromEnvironment()))) {
    return { ok: true, projectFiles: { kind: 'none' } };
  }
  const { directory, sourceTarget } = input;
  const placement = input.placement ?? (sourceTarget && directory?.kind === 'path' ? {
    kind: 'machine' as const, target: sourceTarget, projectFilesSource: { target: sourceTarget, directory: directory.path },
  } : undefined);
  const result = await prepareSessionProjectFilesSource({ ...input, placement, cloneSource: true });
  if (!result.ok) return result;
  const repository = choice.source ?? result.cloneSource?.source;
  if (!repository) return { ok: false, errorCode: PROJECT_FILES_CLONE_SOURCE_UNAVAILABLE, error: PROJECT_FILES_CLONE_SOURCE_UNAVAILABLE };
  const branch = choice.branch ?? result.cloneSource?.branch;
  if (!branch) return { ok: false, errorCode: 'ref_unavailable', error: 'ref_unavailable' };
  return { ok: true, projectFiles: { ...choice, source: repository, branch } };
}

type CopiedProjectFiles = Extract<SessionProjectFilesV1, { kind: 'copy_once' | 'sync' }>;

function prepareCopiedProjectFiles<T extends CopiedProjectFiles>(projectFiles: T, wholeFolder?: true): T {
  if (!wholeFolder && !projectFiles.contentPolicy) return projectFiles;
  const policy = projectFiles.contentPolicy ?? createDefaultWorkspaceContentPolicyV1();
  return { ...projectFiles, contentPolicy: createWorkspaceContentPolicyForTransfer({
    ...policy, selection: wholeFolder ? 'all_files' : policy.selection,
  }) };
}

/** A folder without a repository has no Git ignore rules to select by. */
export function selectWholeFolder<T extends CopiedProjectFiles>(projectFiles: T): T {
  return prepareCopiedProjectFiles(projectFiles, true);
}

/** Opens the folder a sandbox on this computer copies from and names what of it is copied. */
export async function openSandboxCopySource(input: Readonly<{
  placement: SessionPlacementSelectionV1;
  projectFiles?: ResolvedSessionProjectFilesV1;
  invokeReviewedChild?: HostReviewedChildPortV1['invoke'];
  signal?: AbortSignal;
}>): Promise<Pick<SessionManagedTargetPlacementV1, 'projectFilesSourceWorkspace' | 'projectFiles'>> {
  const { projectFiles } = input;
  const opened = await prepareSessionProjectFilesSource(input);
  if (!opened.ok) throw createActionExecuteFailureError(opened);
  const effective = projectFiles?.kind === 'copy_once' || projectFiles?.kind === 'sync'
    ? prepareCopiedProjectFiles(projectFiles, opened.noRepository) : projectFiles;
  return {
    ...(isManagedWorkspaceRefV2(opened.sourceWorkspace) ? {} : { projectFilesSourceWorkspace: opened.sourceWorkspace }),
    ...(effective ? { projectFiles: effective } : {}),
  };
}

/** Enrolled and retained native destinations use the same admitted Project Open child. */
export async function prepareSessionProjectFilesTarget(input: Readonly<{
  sourceWorkspace: WorkspaceAddressV2;
  sourceNoRepository?: true;
  executionTarget: SessionExecutionTargetV1;
  targetDirectory: string;
  projectFiles?: CopiedProjectFiles;
  targetManaged?: Pick<ManagedWorkspaceRefV2, 'managedId' | 'controller'>;
  openSessionCopy?: (request: OpenProjectInputV1) => Promise<OpenProjectResultV1>;
  invokeReviewedChild?: HostReviewedChildPortV1['invoke'];
  signal?: AbortSignal;
}>): ReturnType<typeof invokeReviewedProjectOpen> {
  const choice = prepareCopiedProjectFiles(input.projectFiles ?? { kind: 'copy_once' }, input.sourceNoRepository);
  const contentPolicy = choice.contentPolicy ?? createDefaultWorkspaceContentPolicyV1();
  const request = buildWorkspaceSyncMaterializationOpenInputV1({
    serverId: input.executionTarget.serverId, source: input.sourceWorkspace,
    targetMachineId: input.executionTarget.machineId, targetPath: input.targetDirectory,
    ...(input.targetManaged ? { targetManaged: input.targetManaged } : {}),
    workspaceAction: choice.kind === 'copy_once' ? { kind: 'copy_once', contentPolicy }
      : { kind: 'create_relationship', mode: choice.mode, contentPolicy, flushBeforeCommit: true },
  });
  if (input.openSessionCopy) {
    const result = await input.openSessionCopy(request);
    if (result.kind === 'opened') return { ok: true, opened: result };
    if (result.kind === 'refused') return projectOpenProjectRefusalV1(result);
    return { ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown', details: result };
  }
  return invokeReviewedProjectOpen({ request, role: SESSION_PROJECT_FILES_OPEN_CHILDREN_V1.target.role,
    invokeReviewedChild: input.invokeReviewedChild, signal: input.signal });
}

export function buildSessionRepositoryCloneRequest(
  choice: Extract<ResolvedSessionProjectFilesV1, { kind: 'git_clone' }>,
  executionTarget: SessionExecutionTargetV1,
  targetDirectory: string,
) {
  return {
    ...executionTarget, source: { kind: 'repository', selector: { ...choice.source, protocol: 'https' } },
    materialization: { kind: 'clone', destinationParentPath: targetDirectory, destinationDirectoryName: 'repository',
      initialCheckout: { branch: choice.branch }, managedSessionCheckout: true,
      ...(choice.gitAccount || choice.gitHubApp ? { authentication: 'connected_account' as const } : {}),
      ...(choice.gitAccount ? { gitAccount: choice.gitAccount } : {}),
      ...(choice.gitHubApp ? { gitHubApp: choice.gitHubApp } : {}) },
  } as const satisfies OpenProjectInputV1;
}

/** Remote Session preparation consumes Project Open's source admission, transfer and clone owners. */
export async function prepareEnrolledSessionProjectFiles(input: Readonly<{
  placement?: SessionPlacementSelectionV1;
  projectFiles?: SessionProjectFilesV1;
  executionTarget: SessionExecutionTargetV1;
  directory?: SessionDirectoryIntentV1;
  sessionCopy?: { scope: SessionStartCopySourceV1; open(request: OpenProjectInputV1): Promise<OpenProjectResultV1> };
  /** Allocated by the destination daemon's existing managed-directory preparation. */
  targetDirectory: string;
  invokeReviewedChild?: HostReviewedChildPortV1['invoke'];
  signal?: AbortSignal;
}>): Promise<EnrolledSessionProjectFiles> {
  if (input.sessionCopy) {
    const { scope, open } = input.sessionCopy;
    const projectFiles = { kind: 'copy_once' as const, contentPolicy: scope.contentPolicy };
    const target = await prepareSessionProjectFilesTarget({ sourceWorkspace: scope.source, executionTarget: input.executionTarget,
      targetDirectory: input.targetDirectory, projectFiles, openSessionCopy: open, signal: input.signal });
    return target.ok ? { ok: true, directory: target.opened.directory, workspace: target.opened.workspace, projectFiles,
      sourceWorkspace: scope.source, projectFilesOrigin: { sourceWorkspace: scope.source, targetWorkspace: target.opened.workspace } } : target;
  }
  if (!needsEnrolledSessionProjectFilesOpenV1(input)) return { ok: true, directory: input.targetDirectory };
  if (!input.invokeReviewedChild) return { ok: false, errorCode: 'credential_scope_denied', error: 'credential_scope_denied' };
  const open = (request: OpenProjectInputV1, role: string) => invokeReviewedProjectOpen({ request, role,
    invokeReviewedChild: input.invokeReviewedChild, signal: input.signal });
  const { projectFiles = { kind: 'copy_once' } } = readSessionPlacementProjectFilesV1(input.placement, input.projectFiles);
  const resolved = await resolveSessionProjectFiles({ ...input, projectFiles });
  if (!resolved.ok) return resolved;
  const choice = resolved.projectFiles;
  if (choice.kind === 'none') return { ok: true, directory: input.targetDirectory };
  if (choice.kind === 'git_clone') {
    const cloned = await open(OpenProjectInputV1Schema.parse(
      buildSessionRepositoryCloneRequest(choice, input.executionTarget, input.targetDirectory),
    ), SESSION_PROJECT_FILES_OPEN_CHILDREN_V1.target.role);
    if (!cloned.ok) return cloned;
    const repository = readScmHostingRepositoryIdentity({ ...choice.source.provider,
      nameWithOwner: choice.source.repository.nameWithOwner });
    return { ok: true, directory: cloned.opened.directory, workspace: cloned.opened.workspace, projectFiles: choice,
      ...(repository ? { managedGitCheckout: { repository, targetWorkspace: cloned.opened.workspace,
        checkoutPath: cloned.opened.directory } } : {}) };
  }
  const sourceInput = input.placement ? buildSessionProjectFilesSourceOpenInputV1(input.placement) : null;
  if (!sourceInput) return { ok: false, errorCode: 'source_unavailable', error: 'source_unavailable' };
  if (sourceInput.serverId !== input.executionTarget.serverId)
    return { ok: false, errorCode: 'server_scope_mismatch', error: 'server_scope_mismatch' };
  const source = await prepareSessionProjectFilesSource({ placement: input.placement!,
    invokeReviewedChild: input.invokeReviewedChild, signal: input.signal });
  if (!source.ok) return source;
  const target = await prepareSessionProjectFilesTarget({ sourceWorkspace: source.sourceWorkspace,
    ...(source.noRepository ? { sourceNoRepository: true as const } : {}),
    executionTarget: input.executionTarget, targetDirectory: input.targetDirectory, projectFiles: choice,
    invokeReviewedChild: input.invokeReviewedChild, signal: input.signal });
  return target.ok ? { ok: true, directory: target.opened.directory, workspace: target.opened.workspace,
    sourceWorkspace: source.sourceWorkspace,
    ...(choice.kind === 'copy_once' ? { projectFilesOrigin: {
      sourceWorkspace: source.sourceWorkspace, targetWorkspace: target.opened.workspace,
      ...(target.opened.copyOnceBaseline ? { baseline: target.opened.copyOnceBaseline } : {}),
    } } : {}) } : target;
}
