import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type {
  WorkflowAuthoredProducerRef,
  WorkflowWorkspaceCreationIntentV1,
  WorkflowWorkspaceDescriptorV1,
  WorkflowWorkspaceResolutionV1,
  WorkflowWorkspaceSelection,
  WorkflowAcceptedWorkspaceTargetPreparation,
  WorkflowProjectTargetV1,
} from '@happier-dev/protocol/workflows';
import { workflowDefinitionInvocationBlocksV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { WorkflowCommittedRevisionV1Schema, WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1, WORKFLOW_PROJECT_FILES_COPY_UNAVAILABLE_V1, readWorkflowStepSessionCreationKey, withoutUnchosenWorkflowCloneV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import type { WorkflowAcceptedSnapshotV1, WorkflowDefinitionV1, WorkflowWorkspaceProgressV1 } from '@happier-dev/protocol';
import { isAgentStartActionV1 } from '@happier-dev/protocol/actions/agentStartActions';
import { PULL_REQUEST_REVIEW_TRIAGE_ACTION_IDS } from '@happier-dev/protocol/workflows/workflowEffectActionIdsV1';
import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { MANAGED_POWER_REQUIRED } from '@happier-dev/protocol/machines/managed/managedRefusalCodeV1';
import { readSessionPlacementProjectFilesV1, type SessionPlacementSelectionV1, type SessionProjectFilesV1 } from '@happier-dev/protocol/sessions/creation/sessionPlacementSelectionV1';
import { internalTaskBaseUnavailableV1, type InternalTaskStartAdmissionV1 } from '@happier-dev/protocol/actions/internalTaskActions';
import { prepareSessionStartV1 } from '@happier-dev/protocol/sessions/creation/resolveSessionStartV1';
import type { SessionExecutionTargetV1 } from '@happier-dev/protocol/sessions/creation/sessionExecutionTargetV1';
import { workspaceAddressFromRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { isServerProfileHomeIdentity } from '@/server/serverProfiles';
import { matchesAcceptedManagedWorkspaceRef } from '@/workspaces/acceptedManagedWorkspace';
import { resolveWorkspaceRefForMachineRoot } from '@/workspaces/workspaceRefsV1';
import { resolveSessionTargetWorkspace } from '@/daemon/sessions/sessionTargetWorkspaces';
import { readManagedWorkspaceFailureCode } from '@/workspaces/source/managedWorkspaceFailure';
import {
  currentWorkspaceSource, runWithWorkspaceSourceDemand, selectWorkspaceSource,
  type WorkspaceSource, type WorkspaceSourcePlacement,
} from '@/workspaces/source/workspaceSource';

import { getPathRemainderWithinBase } from '@/session/handoff/paths/sessionHandoffPathNormalization';
import { inspectWorkspaceLocationWithScmWorkspace } from '@/scm/workspace/workspaceLocationInspection';
import { realizeWorkspaceCheckoutWithScmWorkspaceSource } from '@/scm/workspace/workspaceCheckoutOperations';
import { DirectoryInCheckoutError, resolveDirectoryInCheckout } from '@/workspaces/activation/resolveDirectoryInCheckout';
import {
  canonicalAbsolutePathsEqual,
  resolveCanonicalAbsolutePath,
} from '@/utils/path/expandHomeDirPath';
import {
  workflowInvocationKey,
  type WorkflowConversationWorkspace,
  type WorkflowCoordinatorInvocation,
  type WorkflowCoordinatorStore,
  type WorkflowWorkspaceResolver,
} from './coordinator';
import { walkWorkflowBlocks } from './workflowDefinitionTraversal';
import { WorkflowInputResolutionError, type WorkflowJsonValue } from './input';

export type WorkflowWorkspaceDescriptor = WorkflowWorkspaceDescriptorV1;
export type WorkflowWorkspaceCreationIntent = WorkflowWorkspaceCreationIntentV1;
export type WorkflowWorkspaceResolution = WorkflowWorkspaceResolutionV1 & {
  sessionStartBaseProvenance?: NonNullable<InternalTaskStartAdmissionV1['base']>['source'];
};
export type WorkflowWorkspaceSource = Readonly<{
  descriptor: WorkflowWorkspaceDescriptor;
  creationIntent?: WorkflowWorkspaceCreationIntent;
}>;
export type WorkflowWorkspaceRestoreResult = Readonly<{ ok: true }> | Readonly<{
  ok: false;
  code: 'workflow_workspace_restore_unavailable' | 'workflow_workspace_restore_failed';
}>;

type Dependencies = Readonly<{
  resolveProducerWorkspace?: (producer: WorkflowAuthoredProducerRef) => Promise<WorkflowWorkspaceSource | null>;
  resolveBaseRevision?: NonNullable<Parameters<WorkflowWorkspaceResolver>[0]['resolveBaseRevision']>;
  inspectLocation?: (input: Readonly<{ candidatePath: string }>) => Promise<Readonly<{
    inspection: Readonly<{ rootPath: string }>;
  }> | null>;
  inspectCommittedRevision?: (directory: string) => Promise<string | null>;
  fetchExpectedHead?: (input: Readonly<{ sourcePath: string; expectedHeadSha: string }>) =>
    Promise<true | Extract<WorkflowWorkspaceResolution, { ok: false }> | null>;
  realizeWorktree?: (intent: WorkflowWorkspaceCreationIntent & { preferredDisplayName?: string }) => Promise<Readonly<{ directory: string; checkoutRootPath: string; branchName: string }> | null>;
  persistCreationIntent?: (intent: WorkflowWorkspaceCreationIntent) => Promise<void>;
  persistWorkspace?: (workspace: WorkflowWorkspaceDescriptor) => Promise<void>;
  verifyRecordedWorkspace?: (
    workspace: WorkflowWorkspaceDescriptor,
    creationIntent?: WorkflowWorkspaceCreationIntent,
  ) => Promise<'available' | 'missing' | 'conflict'>;
}>;

function sameWorkspace(left: WorkflowConversationWorkspace, right: WorkflowConversationWorkspace): boolean {
  return left.machineId === right.machineId
    && getPathRemainderWithinBase(left.directory, right.directory) === '';
}

/** One worktree for each step of each Run, also under a chosen name: Git gives an existing name its old worktree back. */
function creationDisplayName(runId: string, logicalInvocationRecordId: string, slot?: 'frame_project', chosenName?: string): string {
  const own = `workflow-${runId}-${logicalInvocationRecordId}${slot === 'frame_project' ? '-project' : ''}`;
  return chosenName === undefined ? own : `${chosenName}-${createHash('sha256').update(own).digest('hex').slice(0, 8)}`;
}

async function canonicalizeExistingPath(path: string): Promise<string> {
  try {
    return await currentWorkspaceSource().realpath(path);
  } catch {
    return path;
  }
}

async function canonicalExistingPathsEqual(left: string, right: string): Promise<boolean> {
  if (left === right) return true;
  const [canonicalLeft, canonicalRight] = await Promise.all([
    canonicalizeExistingPath(left),
    canonicalizeExistingPath(right),
  ]);
  return canonicalAbsolutePathsEqual(canonicalLeft, canonicalRight);
}

function inspectWorkflowWorkspaceLocation(input: Readonly<{ candidatePath: string; signal?: AbortSignal }>) {
  // A Run accepts local checkout identity and an optional original revision.
  return inspectWorkspaceLocationWithScmWorkspace({ ...input, includeHostingProviders: false });
}

async function inspectCommittedRevision(directory: string): Promise<string | null> {
  const inspected = await inspectWorkflowWorkspaceLocation({ candidatePath: directory });
  return inspected?.inspection.committedRevision ?? null;
}

/**
 * Revalidates an accepted/recorded descriptor immediately before it can feed a
 * workflow filesystem or agent effect. A normal directory remains usable when
 * no SCM owns it; an SCM-backed descriptor must still resolve to its accepted
 * checkout root.
 */
export async function verifyWorkflowWorkspaceCurrentness(
  workspace: WorkflowWorkspaceDescriptor,
  input: Readonly<{
    creationIntent?: WorkflowWorkspaceCreationIntent;
    pathIsDirectory?: (path: string) => Promise<boolean>;
    inspectLocation?: (input: Readonly<{ candidatePath: string }>) => Promise<Readonly<{
      backendId?: string;
      inspection: Readonly<{ rootPath: string }>;
      checkoutDiscovery?: readonly Readonly<{
        kind: string;
        path?: string;
        repositoryIdentityPath?: string;
      }>[];
    }> | null>;
  }> = {},
): Promise<'available' | 'missing' | 'conflict'> {
  const pathIsDirectory = input.pathIsDirectory ?? (async (path: string) => {
    try {
      return (await currentWorkspaceSource().stat(path)).isDirectory();
    } catch {
      return false;
    }
  });
  if (!await pathIsDirectory(workspace.directory)) return 'missing';
  const inspected = await (input.inspectLocation ?? inspectWorkflowWorkspaceLocation)({
    candidatePath: workspace.directory,
  });
  if (!inspected) return workspace.checkout ? 'conflict' : 'available';
  let canonicalCheckoutRootPromise: Promise<string> | undefined;
  const readCanonicalCheckoutRoot = () => (
    canonicalCheckoutRootPromise ??= canonicalizeExistingPath(workspace.checkoutRootPath)
  );
  if (inspected.inspection.rootPath !== workspace.checkoutRootPath) {
    const [canonicalInspectedRoot, canonicalCheckoutRoot] = await Promise.all([
      canonicalizeExistingPath(inspected.inspection.rootPath),
      readCanonicalCheckoutRoot(),
    ]);
    if (!canonicalAbsolutePathsEqual(canonicalInspectedRoot, canonicalCheckoutRoot)) return 'conflict';
  }
  if (!workspace.checkout) return 'available';
  if (getPathRemainderWithinBase(workspace.directory, workspace.checkoutRootPath) === null) return 'conflict';
  if (!input.creationIntent) return 'conflict';

  const matchingCandidates = (inspected.checkoutDiscovery ?? []).filter(
    (candidate): candidate is NonNullable<typeof inspected.checkoutDiscovery>[number] & {
      path: string;
      repositoryIdentityPath: string;
    } => (
      candidate.kind === workspace.checkout!.kind
      && candidate.path !== undefined
      && candidate.repositoryIdentityPath !== undefined
    ),
  );
  const candidateMatches = await Promise.all(matchingCandidates.map(async (candidate) => {
    if (candidate.path === workspace.checkoutRootPath) return true;
    const [canonicalCandidatePath, canonicalCheckoutRoot] = await Promise.all([
      canonicalizeExistingPath(candidate.path),
      readCanonicalCheckoutRoot(),
    ]);
    return canonicalAbsolutePathsEqual(canonicalCandidatePath, canonicalCheckoutRoot);
  }));
  const matchedIndex = candidateMatches.findIndex(Boolean);
  const checkout = matchedIndex >= 0 ? matchingCandidates[matchedIndex] : undefined;
  if (!checkout?.repositoryIdentityPath) return 'conflict';
  const source = await (input.inspectLocation ?? inspectWorkflowWorkspaceLocation)({
    candidatePath: input.creationIntent.sourceDirectory,
  });
  const sourceCheckout = source?.checkoutDiscovery?.find((candidate) => (
    candidate.kind === workspace.checkout?.kind && candidate.repositoryIdentityPath !== undefined
  ));
  return source?.backendId !== undefined
    && inspected.backendId !== undefined
    && source.backendId === inspected.backendId
    && sourceCheckout?.repositoryIdentityPath !== undefined
    && await canonicalExistingPathsEqual(sourceCheckout.repositoryIdentityPath, checkout.repositoryIdentityPath)
    ? 'available'
    : 'conflict';
}

function workflowUsesOriginalCommittedRevision(definition: WorkflowDefinitionV1): boolean {
  const selectionUsesOriginal = (selection: WorkflowWorkspaceSelection | undefined) => (
    selection?.kind === 'new_worktree' && selection.source.kind === 'original'
  );
  if (selectionUsesOriginal(definition.defaults.workspace)) return true;
  for (const block of walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition))) {
    if (block.kind === 'step' || block.kind === 'action' || block.kind === 'wait' || block.kind === 'workflow') {
      if (selectionUsesOriginal(block.execution?.workspace)) return true;
    }
  }
  return false;
}

/** Canonicalizes only the signed target fields; it performs no filesystem effect. */
export function normalizeWorkflowProjectTarget(input: Readonly<{
  projectTarget: WorkflowProjectTargetV1;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
}>): WorkflowProjectTargetV1 | null {
  const canonical = resolveCanonicalAbsolutePath(input.projectTarget.directory, {
    env: input.env,
    platform: input.platform,
  });
  if (!canonical) return null;
  return {
    machineId: input.projectTarget.machineId,
    directory: canonical.path,
    ...(input.projectTarget.workspaceRefId
      ? { workspaceRefId: input.projectTarget.workspaceRefId }
      : {}),
    ...(input.projectTarget.sessionPlacement ? { sessionPlacement: input.projectTarget.sessionPlacement } : {}),
  };
}

type ManagedWorkflowWorkspace = NonNullable<WorkspaceSourcePlacement['workspace']>;
export type RestoreManagedWorkflowWorkspaceSource = (
  workspace: ManagedWorkflowWorkspace, signal?: AbortSignal,
) => Promise<WorkspaceSource | null>;

/** The work folder of the user a Run's work runs as here, when that is not this computer's own user. */
export type ResolveWorkflowRequesterFolder = (work: 'agent' | 'command', signal?: AbortSignal) => Promise<string | undefined>;

type WorkflowWorkspacePreparation = WorkflowAcceptedWorkspaceTargetPreparation & Readonly<{ workspaceSource?: WorkspaceSource }>;
export type CopyScheduledProjectFiles = (input: Readonly<{
  placement: SessionPlacementSelectionV1;
  projectFiles: Extract<SessionProjectFilesV1, { kind: 'copy_once' }>;
  executionTarget: SessionExecutionTargetV1;
  signal?: AbortSignal;
}>) => Promise<Readonly<{ ok: true; directory: string }> | Extract<WorkflowWorkspacePreparation, { ok: false }>>;

type WorkflowProjectWorkspaceAdmission = Readonly<{
  ok: true;
  workspaceSource?: WorkspaceSource;
  workspaceRef?: WorkspaceRefV1;
  prepare(definition: WorkflowDefinitionV1): Promise<WorkflowWorkspacePreparation>;
}> | Extract<WorkflowAcceptedWorkspaceTargetPreparation, { ok: false }>;

/** Open the already-admitted source through the shared workspace routing owner. */
export async function selectManagedWorkflowWorkspaceSource(input: Readonly<{
  workspace: ManagedWorkflowWorkspace;
  accountId: string;
  restore?: RestoreManagedWorkflowWorkspaceSource;
  signal?: AbortSignal;
}>): Promise<WorkspaceSource | null> {
  try {
    return await selectWorkspaceSource({ workspace: input.workspace, requesterAccountId: input.accountId },
      resolveSessionTargetWorkspace, undefined, workspace => input.restore?.(workspace, input.signal) ?? Promise.resolve(null));
  } catch (error) {
    input.signal?.throwIfAborted();
    const code = readManagedWorkspaceFailureCode(error)
      ?? (error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : undefined);
    switch (code) {
      case 'workspace_target_unavailable':
      case MANAGED_POWER_REQUIRED:
      case 'admission_unavailable':
      case 'managed_target_access_unavailable':
        return null;
    }
    throw error;
  }
}

/** Bind the selected Project once, before a repository definition can read its filesystem. */
export async function admitWorkflowProjectWorkspace(input: Readonly<{
  projectTarget: WorkflowProjectTargetV1;
  executionTargetKind?: WorkflowAcceptedSnapshotV1['executionTarget']['kind'];
  currentServerId?: string;
  currentServerProfileId?: string;
  resolveCurrentServerId?: () => Promise<string>;
  accountId?: string;
  restoreManagedWorkspaceSource?: RestoreManagedWorkflowWorkspaceSource;
  signal?: AbortSignal;
  resolveWorkspaceRef?: (workspaceRefId: string) => WorkspaceRefV1 | null | Promise<WorkspaceRefV1 | null>;
  readRepositoryWorkspaceRefs?: () => Promise<readonly WorkspaceRefV1[]>;
  resolveRequesterFolder?: ResolveWorkflowRequesterFolder;
  copyScheduledProjectFiles?: CopyScheduledProjectFiles;
  copyPressedProjectFiles?: () => ReturnType<CopyScheduledProjectFiles>;
  prepareWorkflowStartRepository?: () => Promise<string>;
  /** Files from the preset which supplied this Run's computer, when the claim can open them. */
  presetClaim?: Readonly<{ projectFiles?: SessionProjectFilesV1 }>;
  /** This computer made the directory because the start named no folder. */
  withoutFolder?: boolean;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  inspectLocation?: (input: Readonly<{ candidatePath: string }>) => Promise<Readonly<{
    inspection: Readonly<{ rootPath: string; committedRevision?: string }>;
  }> | null>;
  pathIsDirectory?: (path: string) => Promise<boolean>;
}>): Promise<WorkflowProjectWorkspaceAdmission> {
  let projectTarget = input.projectTarget;
  const requested = projectTarget.sessionPlacement;
  const { projectFiles, projectFilesSource } = readSessionPlacementProjectFilesV1(requested, input.presetClaim?.projectFiles);
  // A preset start that named no folder has nothing to copy, whatever the preset's own default is.
  const withoutProject = requested?.kind === 'preset' && input.presetClaim !== undefined && !projectFilesSource
    && requested.projectFiles?.kind !== 'copy_once';
  const copies = projectFiles?.kind === 'copy_once' && !withoutProject;
  const unavailable = { ok: false, code: WORKFLOW_PROJECT_FILES_COPY_UNAVAILABLE_V1 } as const;
  const opensSandbox = requested?.kind === 'machine' && requested.configuredSandbox !== undefined;
  const sandboxCopies = copies && opensSandbox;
  // Older Pool claims carry the invocation-folder sentinel even if they retained a source descriptor.
  const opaqueAuthoredFolder = projectFiles === undefined && projectTarget.directory !== WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1;
  const currentServerId = projectFilesSource && (copies || opaqueAuthoredFolder)
    ? input.currentServerId ?? await input.resolveCurrentServerId?.() : input.currentServerId;
  const isCurrentHome = (candidate: string) => candidate === currentServerId
    || (input.currentServerProfileId !== undefined && isServerProfileHomeIdentity(input.currentServerProfileId, candidate));
  const opaqueRemoteFolder = opaqueAuthoredFolder && projectFilesSource !== undefined
    && ('workspace' in projectFilesSource || projectFilesSource.target.machineId !== projectTarget.machineId
      || !isCurrentHome(projectFilesSource.target.serverId));
  // A configured Sandbox without a source descriptor copies its admitted local Project directory.
  if (copies && (!sandboxCopies || projectFilesSource)) {
    if (!requested || !projectFilesSource || 'workspace' in projectFilesSource
      || !currentServerId || !isCurrentHome(projectFilesSource.target.serverId)) return unavailable;
    const executionTarget = { serverId: currentServerId, machineId: projectTarget.machineId };
    if (requested.kind === 'machine' && (requested.target.machineId !== executionTarget.machineId
      || !isCurrentHome(requested.target.serverId))) return unavailable;

    if (projectFilesSource.target.machineId === executionTarget.machineId) {
      projectTarget = { ...projectTarget, directory: projectFilesSource.directory };
    } else {
      if (sandboxCopies) return unavailable;
      const copied = input.copyPressedProjectFiles ? await input.copyPressedProjectFiles()
        : await input.copyScheduledProjectFiles?.({ placement: requested, projectFiles, executionTarget, signal: input.signal });
      if (!copied) return unavailable;
      if (!copied.ok) return copied;
      projectTarget = { machineId: executionTarget.machineId, directory: copied.directory, sessionPlacement: requested };
    }
  } else if (withoutProject) {
    projectTarget = { ...projectTarget, directory: WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1 };
  }
  const openedRepository = await input.prepareWorkflowStartRepository?.();
  if (openedRepository !== undefined) projectTarget = { ...projectTarget, directory: openedRepository };
  // The accepted checkout supplies any children. The Sandbox opener takes the start's choice as it was made.
  // With no folder chosen, a clone that would take the folder's repository has none to take.
  const childProjectFiles = !opensSandbox && (openedRepository !== undefined || projectFiles?.kind === 'copy_once'
    || projectFiles === undefined && projectFilesSource
    || withoutProject && projectFiles?.kind === 'git_clone' && !projectFiles.source)
    ? { kind: 'none' as const } : projectFiles;
  const normalizedTarget = normalizeWorkflowProjectTarget({
    projectTarget,
    env: input.env,
    platform: input.platform,
  });
  const directoryUnavailable = copies || opaqueRemoteFolder ? unavailable : { ok: false as const, code: 'workspace_unavailable' as const };
  if (!normalizedTarget) return directoryUnavailable;
  const requestedPlacement = normalizedTarget.sessionPlacement;
  const requestedManaged = requestedPlacement?.kind === 'in_place' ? requestedPlacement.workspace : undefined;
  const explicitRefId = requestedManaged?.workspaceId ?? normalizedTarget.workspaceRefId;
  const inspectLocation = input.inspectLocation ?? inspectWorkflowWorkspaceLocation;
  const repositoryLocation = !explicitRefId && input.readRepositoryWorkspaceRefs && input.currentServerId
    ? await Promise.all([
      inspectLocation({ candidatePath: normalizedTarget.directory, signal: input.signal }),
      input.readRepositoryWorkspaceRefs(),
    ]) : undefined;
  const workspaceRef = explicitRefId ? await input.resolveWorkspaceRef?.(explicitRefId) ?? null
    : repositoryLocation ? resolveWorkspaceRefForMachineRoot(repositoryLocation[1], {
      serverId: input.currentServerId,
      machineId: normalizedTarget.machineId,
      rootPath: repositoryLocation[0]?.inspection.rootPath ?? normalizedTarget.directory,
    }) : null;
  if (!explicitRefId && input.readRepositoryWorkspaceRefs && !workspaceRef) return directoryUnavailable;
  const refId = explicitRefId ?? workspaceRef?.id;
  // A Project-launched Run can name the checkout by its signed Account row id.
  const selectedAddress = requestedPlacement === undefined && workspaceRef ? workspaceAddressFromRefV2(workspaceRef) : undefined;
  const managed = requestedManaged ?? (selectedAddress?.kind === 'managed' ? selectedAddress : undefined);
  // Detached Run admission currently carries a controller cwd, not a guest address.
  if (managed && input.executionTargetKind === 'detached_run') return { ok: false, code: 'workflow_in_place_not_available' };
  const placement = managed ? { kind: 'in_place' as const, workspace: managed } : requestedPlacement;
  if (managed && (input.currentServerId !== managed.serverId || normalizedTarget.machineId !== managed.controller.machineId
    || (normalizedTarget.workspaceRefId && normalizedTarget.workspaceRefId !== refId)
    || getPathRemainderWithinBase(normalizedTarget.directory, managed.rootPath) === null)) {
    return { ok: false, code: 'workspace_conflict' };
  }
  let workspaceSource: WorkspaceSource | undefined;
  if (managed) {
    if (!input.accountId || requestedManaged && !matchesAcceptedManagedWorkspaceRef(workspaceRef, requestedManaged)) {
      return { ok: false, code: 'workspace_conflict' };
    }
    workspaceSource = await selectManagedWorkflowWorkspaceSource({ workspace: managed,
      accountId: input.accountId, restore: input.restoreManagedWorkspaceSource, signal: input.signal }) ?? undefined;
    if (!workspaceSource) return { ok: false, code: 'workspace_unavailable' };
  } else if (refId && (!workspaceRef
    || (input.currentServerId !== undefined && workspaceRef.serverId !== input.currentServerId)
    || workspaceRef.machineId !== normalizedTarget.machineId)) {
    return { ok: false, code: 'workspace_conflict' };
  }

  const prepare = async (definition: WorkflowDefinitionV1, target = normalizedTarget,
    sessionPlacement = placement, projectFilesForChild = childProjectFiles): Promise<WorkflowWorkspacePreparation> => {
    const pathIsDirectory = input.pathIsDirectory ?? (async (path: string) => {
      try {
        return (await currentWorkspaceSource().stat(path)).isDirectory();
      } catch {
        return false;
      }
    });
    if (opaqueRemoteFolder) {
      try {
        if ((await currentWorkspaceSource().readdir(target.directory)).length === 0) return unavailable;
      } catch {
        input.signal?.throwIfAborted();
        return unavailable;
      }
    } else if (!await pathIsDirectory(target.directory)) {
      return directoryUnavailable;
    }
    const inspected = repositoryLocation ? repositoryLocation[0] : await inspectLocation({
      candidatePath: target.directory, signal: input.signal,
    });
    if (workspaceRef && (inspected
      ? getPathRemainderWithinBase(workspaceRef.rootPath, inspected.inspection.rootPath) !== ''
      : getPathRemainderWithinBase(target.directory, workspaceRef.rootPath) === null)) {
      return { ok: false, code: 'workspace_conflict' };
    }
    const project: WorkflowWorkspaceDescriptor = {
      machineId: target.machineId,
      directory: target.directory,
      checkoutRootPath: inspected?.inspection.rootPath ?? workspaceRef?.rootPath ?? target.directory,
      ...(refId ? { workspaceRefId: refId } : {}),
    };
    const workspaceTarget = { project, ...(sessionPlacement ? { sessionPlacement } : {}),
      ...(projectFilesForChild ? { projectFiles: projectFilesForChild } : {}) };
    const originalCommittedRevision = inspected?.inspection.committedRevision;
    if (!originalCommittedRevision && workflowUsesOriginalCommittedRevision(definition)) {
      return { ok: false, code: 'committed_revision_unavailable' };
    }
    return { ok: true,
      workspaceTarget: { ...workspaceTarget, ...(originalCommittedRevision ? { originalCommittedRevision } : {}) },
      ...(workspaceSource ? { workspaceSource } : {}),
    };
  };
  return { ok: true, ...(workspaceSource ? { workspaceSource } : {}), ...(workspaceRef ? { workspaceRef } : {}),
    prepare: async definition => {
      if (workspaceSource) return await runWithWorkspaceSourceDemand(workspaceSource, () => prepare(definition));
      // "No folder" means the home of whoever works there. Another user can't enter this computer owner's home,
      // so every step shares the folder that user already has. A folder somebody named stays that folder.
      const work = !copies && (input.withoutFolder || projectTarget.directory === WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1) && !refId
        ? readWorkflowRequesterWork(definition) : null;
      if (!work || !input.resolveRequesterFolder) return await prepare(definition);
      let folder: string | undefined;
      try {
        folder = await input.resolveRequesterFolder(work, input.signal);
      } catch (error) {
        input.signal?.throwIfAborted();
        if (!(error instanceof Error && 'code' in error && error.code === 'agent_isolation_unavailable')) throw error;
        return { ok: false, code: 'agent_isolation_unavailable' };
      }
      if (!folder) return await prepare(definition);
      const requesterTarget = withoutUnchosenWorkflowCloneV1({ ...projectTarget, directory: folder });
      const normalized = normalizeWorkflowProjectTarget({ projectTarget: requesterTarget, env: input.env, platform: input.platform });
      return normalized ? await prepare(definition, normalized, normalized.sessionPlacement,
        requesterTarget.sessionPlacement === projectTarget.sessionPlacement ? childProjectFiles : { kind: 'none' })
        : { ok: false, code: 'workspace_unavailable' };
    } };
}

/**
 * What of a Run may work as another user than this computer's own: its Agents always, its commands only for a
 * requester who has their own user. A nested Workflow isn't read yet here, so it counts as one that starts an Agent.
 */
function readWorkflowRequesterWork(definition: WorkflowDefinitionV1): 'agent' | 'command' | null {
  const blocks = walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition));
  if (blocks.some(block => block.kind === 'step' || block.kind === 'workflow'
    || block.kind === 'action' && isAgentStartActionV1(block.actionId))) return 'agent';
  return blocks.some(block => block.kind === 'action' && block.actionId === 'machines.command.run') ? 'command' : null;
}

/** Freeze the admitted Project path, SCM root, and optional original Git revision. */
export async function prepareWorkflowAcceptedWorkspaceTarget(input: Parameters<typeof admitWorkflowProjectWorkspace>[0]
  & Readonly<{ definition: WorkflowDefinitionV1 }>): Promise<WorkflowWorkspacePreparation> {
  const admitted = await admitWorkflowProjectWorkspace(input);
  return admitted.ok ? await admitted.prepare(input.definition) : admitted;
}

async function realizeWorktree(intent: WorkflowWorkspaceCreationIntent & { preferredDisplayName?: string }): Promise<Readonly<{
  directory: string;
  checkoutRootPath: string;
  branchName: string;
}> | null> {
  const realized = await realizeWorkspaceCheckoutWithScmWorkspaceSource({
    sourcePath: intent.sourceDirectory,
    checkoutCreation: intent,
  });
  if (!realized) return null;
  let directory: string;
  try {
    directory = await resolveDirectoryInCheckout({
      sourceDirectory: intent.sourceDirectory,
      sourceRootPath: realized.sourceRootPath,
      checkoutRootPath: realized.realization.targetPath,
      source: currentWorkspaceSource(),
    });
  } catch (error) {
    if (error instanceof DirectoryInCheckoutError) return null;
    throw error;
  }
  return {
    directory,
    checkoutRootPath: realized.realization.targetPath,
    branchName: realized.realization.branchName,
  };
}

/** Restores only the exact recorded checkout; it never chooses a replacement path. */
export async function restoreRecordedWorkflowWorkspace(input: Readonly<{
  workspace: WorkflowWorkspaceProgressV1;
  verify?: (
    workspace: WorkflowWorkspaceDescriptor,
    creationIntent?: WorkflowWorkspaceCreationIntent,
  ) => Promise<'available' | 'missing' | 'conflict'>;
}>): Promise<WorkflowWorkspaceRestoreResult> {
  const descriptor = input.workspace.descriptor;
  const intent = input.workspace.creationIntent;
  if (!descriptor || !intent || !descriptor.checkout) return { ok: false, code: 'workflow_workspace_restore_unavailable' };
  const verify = input.verify ?? (async (workspace, creationIntent) => (
    await verifyWorkflowWorkspaceCurrentness(workspace, { creationIntent })
  ));
  try {
    return await verify(descriptor, intent) === 'available'
      ? { ok: true }
      : { ok: false, code: 'workflow_workspace_restore_unavailable' };
  } catch {
    return { ok: false, code: 'workflow_workspace_restore_failed' };
  }
}

export async function resolveWorkflowWorkspace(input: Readonly<{
  selection: WorkflowWorkspaceSelection;
  defaultSelection: WorkflowWorkspaceSelection;
  projectWorkspace: WorkflowWorkspaceDescriptor;
  projectWorkspaceCreationIntent?: WorkflowWorkspaceCreationIntent;
  runId: string;
  logicalInvocationRecordId: string;
  /** A Workflow frame's selected project and lazy default are separate correspondence slots. */
  creationSlot?: 'frame_project';
  originalCommittedRevision?: string;
  expectedHeadSha?: string;
  taskStart?: InternalTaskStartAdmissionV1;
  /** Resolved stable workflow default when a step forks from `workflow`. */
  workflowWorkspace?: WorkflowWorkspaceSource;
  /** Exact inherited correspondence, including a session-bound cwd or lazy default. */
  inheritedWorkspace?: WorkflowWorkspaceSource;
  conversationWorkspace?: WorkflowConversationWorkspace;
  freshSessionWorkspace?: WorkflowConversationWorkspace;
  recorded?: Readonly<{ creationIntent?: WorkflowWorkspaceCreationIntent; workspace?: WorkflowWorkspaceDescriptor; sessionCreationKey?: string }>;
  deps: Dependencies;
}>): Promise<WorkflowWorkspaceResolution> {
  // A reused Session's authenticated cwd is already on its own Machine. It
  // grants no remote filesystem operations or worktree creation to this Run.
  const remoteSessionWorkspace = input.selection.kind === 'inherit' && input.conversationWorkspace
    && input.conversationWorkspace.machineId !== input.projectWorkspace.machineId
    ? input.conversationWorkspace : undefined;
  if (input.recorded?.workspace) {
    if (input.conversationWorkspace && !sameWorkspace(input.conversationWorkspace, input.recorded.workspace)) {
      return { ok: false, code: 'conversation_workspace_mismatch' };
    }
    const recordedRemoteStart = input.recorded.sessionCreationKey && input.recorded.workspace.machineId !== input.projectWorkspace.machineId;
    const verification = remoteSessionWorkspace || recordedRemoteStart ? 'available' : await input.deps.verifyRecordedWorkspace?.(
      input.recorded.workspace,
      input.recorded.creationIntent,
    ) ?? 'available';
    if (verification !== 'available') return { ok: false, code: verification === 'missing' ? 'workspace_unavailable' : 'workspace_conflict' };
    const sessionStartBaseProvenance = input.recorded.creationIntent?.taskStart?.base?.source;
    return { ok: true, workspace: input.recorded.workspace,
      ...(sessionStartBaseProvenance ? { sessionStartBaseProvenance } : {}) };
  }

  const selection = input.selection.kind === 'inherit' ? input.defaultSelection : input.selection;
  const freshDestination = input.freshSessionWorkspace;
  const remoteStart = freshDestination && freshDestination.machineId !== input.projectWorkspace.machineId;
  let source: WorkflowWorkspaceSource;
  if (selection.kind === 'inherit' || selection.kind === 'project_checkout') {
    source = remoteStart ? { descriptor: { ...freshDestination, checkoutRootPath: freshDestination.directory } }
      : input.selection.kind === 'inherit' && input.inheritedWorkspace
      ? input.inheritedWorkspace
      : { descriptor: input.projectWorkspace,
        ...(input.projectWorkspaceCreationIntent ? { creationIntent: input.projectWorkspaceCreationIntent } : {}) };
  } else if (selection.kind === 'from_step') {
    const resolved = await input.deps.resolveProducerWorkspace?.(selection.producer);
    if (!resolved) return { ok: false, code: 'source_workspace_unavailable' };
    source = resolved;
  } else {
    if (selection.source.kind === 'step') {
      const resolved = await input.deps.resolveProducerWorkspace?.(selection.source.producer);
      if (!resolved) return { ok: false, code: 'source_workspace_unavailable' };
      source = resolved;
    } else {
      source = selection.source.kind === 'workflow' && input.workflowWorkspace
        ? input.workflowWorkspace
        : { descriptor: input.projectWorkspace,
          ...(input.projectWorkspaceCreationIntent ? { creationIntent: input.projectWorkspaceCreationIntent } : {}) };
    }
  }
  const sourceWorkspace = source.descriptor;

  if (remoteStart && (!sameWorkspace(sourceWorkspace, freshDestination) || selection.kind === 'new_worktree')) {
    return { ok: false, code: 'workspace_conflict' };
  }

  if (!remoteStart && sourceWorkspace.machineId !== input.projectWorkspace.machineId
    && (!remoteSessionWorkspace || !sameWorkspace(remoteSessionWorkspace, sourceWorkspace) || selection.kind === 'new_worktree')) {
    return { ok: false, code: 'workspace_conflict' };
  }

  const sourceVerification = remoteSessionWorkspace || remoteStart ? 'available'
    : await input.deps.verifyRecordedWorkspace?.(sourceWorkspace, source.creationIntent) ?? 'available';
  if (sourceVerification !== 'available') {
    return {
      ok: false,
      code: sourceVerification === 'missing' ? 'workspace_unavailable' : 'workspace_conflict',
    };
  }

  if (input.conversationWorkspace && (
    selection.kind === 'new_worktree' || !sameWorkspace(input.conversationWorkspace, sourceWorkspace)
  )) {
    return { ok: false, code: 'conversation_workspace_mismatch' };
  }
  if (selection.kind !== 'new_worktree') {
    // Every accepted workspace choice is a row-local recovery fact, including
    // shared project and producer-derived workspaces. Persisting only newly
    // created worktrees would make a replacement coordinator re-resolve a
    // source whose current attempt or checkout may since have changed.
    if (source.creationIntent) await input.deps.persistCreationIntent?.(source.creationIntent);
    await input.deps.persistWorkspace?.(sourceWorkspace);
    return { ok: true, workspace: sourceWorkspace };
  }

  // The approved PR head pins forks of the project checkout. A fork of an
  // earlier step's or Workflow's worktree keeps that producer's commits; the
  // producer was itself pinned to the approved head.
  const expectedHeadSha = selection.source.kind === 'step'
    || (selection.source.kind === 'workflow' && input.workflowWorkspace)
    ? undefined : input.expectedHeadSha;
  const intent = input.recorded?.creationIntent ?? (() => null)();
  let creationIntent = intent;
  let sessionStartBaseProvenance = intent?.taskStart?.base?.source;
  if (!creationIntent) {
    let computedRevision: string | undefined;
    if (selection.baseRevision && expectedHeadSha === undefined) {
      if (!input.deps.resolveBaseRevision) return { ok: false, code: 'committed_revision_unavailable' };
      let value: WorkflowJsonValue | undefined;
      try {
        value = await input.deps.resolveBaseRevision(selection.baseRevision);
      } catch (error) {
        const missing = error instanceof WorkflowInputResolutionError
          && (error.code === 'missing_reference' || error.code === 'referenced_step_did_not_run');
        if (!missing) throw error;
        if (!selection.baseRevision.optional) return { ok: false, code: 'committed_revision_unavailable' };
      }
      if (value !== undefined) {
        const revision = WorkflowCommittedRevisionV1Schema.safeParse(value);
        if (!revision.success) return { ok: false, code: 'committed_revision_unavailable' };
        computedRevision = revision.data;
      }
    }
    let baseRef = expectedHeadSha ?? computedRevision ?? selection.baseRef ?? (selection.source.kind === 'original'
      ? input.originalCommittedRevision ?? null
      : await (input.deps.inspectCommittedRevision ?? inspectCommittedRevision)(sourceWorkspace.checkoutRootPath));
    let taskStart: InternalTaskStartAdmissionV1 | undefined;
    if (selection.taskStart) {
      if (!input.taskStart) return { ok: false, code: 'source_workspace_unavailable' };
      const start = prepareSessionStartV1({
        taskStart: { status: 'applied', start: input.taskStart }, checkoutCreation: { baseRef }, projectBaseRef: baseRef,
      });
      if (!start.ok) return { ok: false, code: 'committed_revision_unavailable' };
      baseRef = start.checkoutCreation.baseRef ?? null;
      taskStart = start.admission;
      sessionStartBaseProvenance = start.provenance.base;
    }
    if (!baseRef) return { ok: false, code: 'committed_revision_unavailable' };
    creationIntent = { kind: 'git_worktree', sourceDirectory: sourceWorkspace.directory, baseRef,
      displayName: creationDisplayName(input.runId, input.logicalInvocationRecordId, input.creationSlot, selection.displayName),
      branchMode: 'new', ...(taskStart ? { taskStart } : {}),
    };
    await input.deps.persistCreationIntent?.(creationIntent);
  }
  if (expectedHeadSha && creationIntent.baseRef !== expectedHeadSha) {
    return { ok: false, code: 'committed_revision_unavailable' };
  }
  const realize = input.deps.realizeWorktree ?? realizeWorktree;
  const realizationIntent = {
    ...creationIntent,
    ...(!intent && selection.displayName !== undefined ? { preferredDisplayName: selection.displayName } : {}),
  };
  const attemptRealization = async () => {
    try {
      return await realize(realizationIntent);
    } catch (error) {
      if ((realizationIntent.taskStart?.base || expectedHeadSha || selection.baseRevision)
        && error && typeof error === 'object' && 'code' in error && error.code === 'ref_unavailable') {
        return 'ref_unavailable' as const;
      }
      throw error;
    }
  };
  // First let the Machine's Git resolve the exact object through its existing remotes.
  let realized = await attemptRealization();
  if (realized === 'ref_unavailable' && expectedHeadSha && input.deps.fetchExpectedHead) {
    const fetched = await input.deps.fetchExpectedHead({ sourcePath: sourceWorkspace.checkoutRootPath, expectedHeadSha });
    if (fetched === true) realized = await attemptRealization();
    else if (fetched !== null) return fetched;
  }
  if (realized === 'ref_unavailable') {
    const base = creationIntent.taskStart?.base;
    if (base?.predecessor && base.source !== 'project') {
      const refusal = internalTaskBaseUnavailableV1(base.predecessor);
      return { ok: false, code: refusal.reason, refusal };
    }
    return { ok: false, code: 'committed_revision_unavailable' };
  }
  if (expectedHeadSha && (!realized
    || await (input.deps.inspectCommittedRevision ?? inspectCommittedRevision)(realized.checkoutRootPath) !== expectedHeadSha)) {
    return { ok: false, code: 'committed_revision_unavailable' };
  }
  if (!realized) return { ok: false, code: 'scm_unavailable' };
  const workspace: WorkflowWorkspaceDescriptor = {
    machineId: input.projectWorkspace.machineId,
    directory: realized.directory,
    checkoutRootPath: realized.checkoutRootPath,
    ...(sourceWorkspace.sourceInvocation
      ? { sourceInvocation: sourceWorkspace.sourceInvocation }
      : {}),
    checkout: { kind: 'git_worktree', branchName: realized.branchName },
  };
  await input.deps.persistWorkspace?.(workspace);
  return { ok: true, workspace, ...(sessionStartBaseProvenance ? { sessionStartBaseProvenance } : {}) };
}

type CoordinatorWorkspaceResolveInput = Parameters<WorkflowWorkspaceResolver>[0];

async function statDirFingerprint(source: WorkspaceSource, path: string): Promise<string | null> {
  try {
    const entry = await source.stat(path);
    if (!entry.isDirectory()) return null;
    return `${entry.dev}:${entry.ino}:${entry.mode}:${entry.ctimeMs}:${entry.mtimeMs}`;
  } catch {
    return null;
  }
}

async function statGitMarkerFingerprint(source: WorkspaceSource, checkoutRootPath: string): Promise<string> {
  try {
    const entry = await source.stat(join(checkoutRootPath, '.git'));
    if (entry.isDirectory()) return `d:${entry.dev}:${entry.ino}:${entry.mode}`;
    if (entry.isFile()) return `f:${entry.dev}:${entry.ino}:${entry.mode}:${entry.size}:${entry.ctimeMs}:${entry.mtimeMs}`;
    return `o:${entry.dev}:${entry.ino}:${entry.mode}:${entry.ctimeMs}:${entry.mtimeMs}`;
  } catch {
    return 'missing';
  }
}

async function readWorkspaceStatFingerprint(
  workspace: WorkflowWorkspaceDescriptor,
  creationIntent?: WorkflowWorkspaceCreationIntent,
): Promise<string | null> {
  const source = currentWorkspaceSource();
  const dirStat = await statDirFingerprint(source, workspace.directory);
  if (!dirStat) return null;
  const rootStat = workspace.checkoutRootPath === workspace.directory
    ? dirStat
    : await statDirFingerprint(source, workspace.checkoutRootPath);
  if (!rootStat) return null;
  const gitMarker = await statGitMarkerFingerprint(source, workspace.checkoutRootPath);
  const sourceDirStat = creationIntent?.sourceDirectory
    ? await statDirFingerprint(source, creationIntent.sourceDirectory)
    : '';
  if (sourceDirStat === null) return null;
  return `${dirStat}|${rootStat}|${gitMarker}|${sourceDirStat}`;
}

/** Binds the pure workspace policy adapter to the coordinator's one row-local persistence owner. */
export function createCoordinatorWorkspaceResolver(input: Readonly<{
  store: WorkflowCoordinatorStore;
  projectWorkspace: WorkflowWorkspaceDescriptor;
  workspaceSource?: WorkspaceSource;
  originalCommittedRevision?: string;
  expectedHeadSha?: string;
  signal?: AbortSignal;
  fetchExpectedHead?: Dependencies['fetchExpectedHead'];
  scm?: Pick<Dependencies, 'inspectLocation' | 'inspectCommittedRevision' | 'realizeWorktree' | 'verifyRecordedWorkspace'>;
}>): (params: CoordinatorWorkspaceResolveInput) => Promise<WorkflowWorkspaceResolution & { publishWithAdmission?: true }> {
  // Claim-scoped, stat-guarded SCM verification cache (strictly bound to this claim & AbortSignal; never a TTL cache).
  const verifiedWorkspaces = new Map<string, string>();
  const inFlightVerifications = new Map<string, Promise<'available' | 'missing' | 'conflict'>>();
  const clearVerifiedWorkspaces = () => {
    verifiedWorkspaces.clear();
    inFlightVerifications.clear();
  };
  if (input.signal) {
    if (input.signal.aborted) clearVerifiedWorkspaces();
    else input.signal.addEventListener('abort', clearVerifiedWorkspaces, { once: true });
  }
  const verifyRaw: NonNullable<Dependencies['verifyRecordedWorkspace']> = input.scm?.verifyRecordedWorkspace
    ?? (async (workspace, creationIntent) => (
      await verifyWorkflowWorkspaceCurrentness(workspace, {
        creationIntent,
        ...(input.scm?.inspectLocation ? { inspectLocation: input.scm.inspectLocation } : {}),
      })
    ));
  const verifyWorkspaceForClaim: NonNullable<Dependencies['verifyRecordedWorkspace']> = async (workspace, creationIntent) => {
    const cacheKey = JSON.stringify([
      currentWorkspaceSource().id,
      workspace.machineId,
      workspace.directory,
      workspace.checkoutRootPath,
      workspace.checkout?.kind ?? '',
      workspace.checkout?.branchName ?? '',
      creationIntent?.sourceDirectory ?? '',
    ]);
    if (input.signal?.aborted) {
      clearVerifiedWorkspaces();
      return await verifyRaw(workspace, creationIntent);
    }
    const fingerprint = await readWorkspaceStatFingerprint(workspace, creationIntent);
    if (fingerprint === null) {
      verifiedWorkspaces.delete(cacheKey);
      return await verifyRaw(workspace, creationIntent);
    }
    if (verifiedWorkspaces.get(cacheKey) === fingerprint) {
      return 'available';
    }
    verifiedWorkspaces.delete(cacheKey);
    const inFlightKey = `${cacheKey}\0${fingerprint}`;
    const existingInFlight = inFlightVerifications.get(inFlightKey);
    if (existingInFlight) return await existingInFlight;
    const pending = verifyRaw(workspace, creationIntent).then((result) => {
      if (result === 'available' && !input.signal?.aborted) {
        verifiedWorkspaces.set(cacheKey, fingerprint);
      } else {
        verifiedWorkspaces.delete(cacheKey);
      }
      return result;
    }).finally(() => {
      inFlightVerifications.delete(inFlightKey);
    });
    inFlightVerifications.set(inFlightKey, pending);
    return await pending;
  };
  const resolve = async (params: CoordinatorWorkspaceResolveInput): Promise<WorkflowWorkspaceResolution & { publishWithAdmission?: true }> => {
    // Review's Triage Actions own their checkout from the occurrence's comparison.
    const triageOwnsCheckout = params.step.actionId === PULL_REQUEST_REVIEW_TRIAGE_ACTION_IDS.prepare
      || params.step.actionId === PULL_REQUEST_REVIEW_TRIAGE_ACTION_IDS.review;
    const expectedHeadSha = triageOwnsCheckout ? undefined : input.expectedHeadSha;
    const pinProjectCheckout = expectedHeadSha !== undefined && params.projectWorkspace?.creationIntent?.baseRef !== expectedHeadSha;
    const pinnedProject: WorkflowWorkspaceSelection = { kind: 'new_worktree', source: { kind: 'original' } };
    const authoredSelection = params.step.execution?.workspace ?? { kind: 'inherit' };
    const authoredDefault = params.definition.defaults.workspace ?? { kind: 'project_checkout' };
    const selection = pinProjectCheckout && authoredSelection.kind === 'project_checkout' ? pinnedProject : authoredSelection;
    const defaultSelection = pinProjectCheckout && (authoredDefault.kind === 'project_checkout' || authoredDefault.kind === 'inherit')
      ? pinnedProject : authoredDefault;
    const frameProject = params.invocation.blockKind === 'workflow';
    const conversationWorkspace = params.conversationWorkspace
      ?? ((params.invocation.execution?.kind === 'session' || params.invocation.execution?.kind === 'session_ready')
        ? params.invocation.workspace?.descriptor : undefined);
    const workspaceProgress = (owner: WorkflowCoordinatorInvocation, selectedProject: boolean) => selectedProject
      ? owner.container?.kind === 'body' ? owner.container.frameProjectWorkspace : undefined
      : owner.workspace;
    const recordedWorkspace = (owner: WorkflowCoordinatorInvocation, selectedProject: boolean) => {
      const workspace = workspaceProgress(owner, selectedProject);
      return workspace ? {
        ...(workspace.creationIntent ? { creationIntent: workspace.creationIntent } : {}),
        ...(workspace.descriptor ? { workspace: workspace.descriptor } : {}),
        ...(workspace.sessionCreationKey ? { sessionCreationKey: workspace.sessionCreationKey } : {}),
      } : undefined;
    };
    const persistWorkspaceProgress = async (owner: WorkflowCoordinatorInvocation,
      progress: WorkflowWorkspaceProgressV1, selectedProject: boolean) => {
      const persistedOwner = owner === params.invocation && params.ensurePersisted
        ? await params.ensurePersisted() : owner;
      if (!selectedProject) {
        // Publishing a fresh Group choice ends the selection wait. A wait on a
        // previously admitted start still belongs to that start.
        const lifecycle = persistedOwner.lifecycle === 'waiting_for_capacity' && !persistedOwner.workspace?.descriptor
          && progress.descriptor && progress.poolWorkerStart ? 'pending' : persistedOwner.lifecycle;
        await input.store.commitFact({ key: persistedOwner.key, lifecycle, workspace: progress });
        return;
      }
      const current = await input.store.read(persistedOwner.key);
      if (current?.container?.kind !== 'body') throw new Error('workflow_frame_container_missing');
      await input.store.commitFact({ key: persistedOwner.key, lifecycle: current.lifecycle,
        container: { ...current.container,
          frameProjectWorkspace: { ...current.container.frameProjectWorkspace, ...progress } } });
    };
    const dependencies = (owner: WorkflowCoordinatorInvocation, selectedProject = false): Dependencies => ({
      resolveBaseRevision: params.resolveBaseRevision,
      ...(input.fetchExpectedHead ? { fetchExpectedHead: input.fetchExpectedHead } : {}),
      ...(input.scm?.inspectCommittedRevision ? { inspectCommittedRevision: input.scm.inspectCommittedRevision } : {}),
      ...(input.scm?.realizeWorktree ? { realizeWorktree: input.scm.realizeWorktree } : {}),
      resolveProducerWorkspace: async (producer) => {
        const record = await params.producerBinding.resolve(producer);
        if (!record) return null;
        const workspace = workspaceProgress(record, record.blockKind === 'workflow');
        return workspace?.descriptor
          ? {
            descriptor: { ...workspace.descriptor, sourceInvocation: { producer, invocationRecordId: record.recordId } },
            ...(workspace.creationIntent ? { creationIntent: workspace.creationIntent } : {}),
          }
          : null;
      },
      persistCreationIntent: async (creationIntent) => {
        await persistWorkspaceProgress(owner, { creationIntent }, selectedProject);
      },
      persistWorkspace: async (descriptor) => {
        const sessionCreationKey = owner === params.invocation && !selectedProject
          ? params.sessionCreationKey ?? (params.freshSessionWorkspace
            ? readWorkflowStepSessionCreationKey(params.runId, owner.recordId) : undefined)
          : undefined;
        await persistWorkspaceProgress(owner, { descriptor,
          ...(sessionCreationKey ? { sessionCreationKey,
            ...(params.poolWorkerStart ? { poolWorkerStart: params.poolWorkerStart } : {}) } : {}),
        }, selectedProject);
      },
      verifyRecordedWorkspace: verifyWorkspaceForClaim,
    });
    const resolveForOwner = (
      owner: WorkflowCoordinatorInvocation,
      selected: WorkflowWorkspaceSelection,
      defaults: WorkflowWorkspaceSelection,
      sources: Readonly<{ workflowWorkspace?: WorkflowWorkspaceSource; inheritedWorkspace?: WorkflowWorkspaceSource }> = {},
      conversationWorkspace?: WorkflowConversationWorkspace,
      selectedProject = false,
      publishWithAdmission = false,
    ) => resolveWorkflowWorkspace({
      selection: selected,
      defaultSelection: defaults,
      projectWorkspace: params.projectWorkspace?.descriptor ?? input.projectWorkspace,
      ...(params.projectWorkspace?.creationIntent
        ? { projectWorkspaceCreationIntent: params.projectWorkspace.creationIntent } : {}),
      ...sources,
      ...(params.taskStart && owner === params.invocation && !selectedProject ? { taskStart: params.taskStart } : {}),
      ...(conversationWorkspace ? { conversationWorkspace } : {}),
      ...(owner === params.invocation && !selectedProject && params.freshSessionWorkspace
        ? { freshSessionWorkspace: params.freshSessionWorkspace } : {}),
      runId: params.runId,
      logicalInvocationRecordId: owner.logicalInvocationRecordId ?? owner.recordId,
      ...(selectedProject ? { creationSlot: 'frame_project' as const } : {}),
      ...(input.originalCommittedRevision ? { originalCommittedRevision: input.originalCommittedRevision } : {}),
      ...(expectedHeadSha ? { expectedHeadSha } : {}),
      recorded: recordedWorkspace(owner, selectedProject),
      deps: { ...dependencies(owner, selectedProject),
        ...(publishWithAdmission ? { persistWorkspace: undefined } : {}) },
    });

    // A leaf's recorded correspondence is exact, even if its lazy default or
    // producer has since changed. Known missing paths are never rematerialized.
    if (workspaceProgress(params.invocation, frameProject)?.descriptor) {
      return await resolveForOwner(params.invocation, selection, defaultSelection, {}, conversationWorkspace, frameProject);
    }
    if (params.freshSessionWorkspace) {
      return await resolveForOwner(params.invocation, selection, defaultSelection, {},
        params.freshSessionWorkspace.machineId === input.projectWorkspace.machineId ? conversationWorkspace : undefined);
    }
    if (selection.kind === 'new_worktree' && conversationWorkspace) {
      return { ok: false, code: 'conversation_workspace_mismatch' };
    }

    if (selection.kind === 'inherit' && params.useConversationWorkspace && conversationWorkspace) {
      const conversation = params.step.execution?.conversation ?? params.definition.defaults.conversation;
      let source: WorkflowWorkspaceSource;
      if (conversation?.kind === 'from_step') {
        const resolved = await dependencies(params.invocation).resolveProducerWorkspace?.(conversation.producer);
        if (!resolved) return { ok: false, code: 'source_workspace_unavailable' };
        source = resolved;
      } else if (params.conversationBinding?.kind === 'shared') {
        const owner = await input.store.readByLogicalInvocation(params.conversationBinding.scopeOwnerKey);
        const sourceId = owner?.sharedConversationInvocationRecordId?.session;
        const record = sourceId ? await input.store.readByLogicalInvocation(sourceId) : undefined;
        if (!record?.workspace?.descriptor) return { ok: false, code: 'source_workspace_unavailable' };
        source = { descriptor: record.workspace.descriptor,
          ...(record.workspace.creationIntent ? { creationIntent: record.workspace.creationIntent } : {}) };
      } else {
        const directory = conversationWorkspace.directory;
        // Remote reuse retains only the Session's cwd. The cwd is the
        // descriptor's scope; no coordinator-side SCM root is inferred.
        const inspected = conversationWorkspace.machineId === input.projectWorkspace.machineId
          ? await (input.scm?.inspectLocation ?? inspectWorkflowWorkspaceLocation)({ candidatePath: directory })
          : null;
        const checkoutRootPath = inspected?.inspection.rootPath ?? directory;
        source = { descriptor: {
          machineId: conversationWorkspace.machineId, directory, checkoutRootPath,
        } };
      }
      return await resolveForOwner(params.invocation, selection, { kind: 'project_checkout' },
        { inheritedWorkspace: source }, conversationWorkspace, frameProject);
    }

    const needsDefault = defaultSelection.kind === 'new_worktree' && (
      selection.kind === 'inherit'
      || (selection.kind === 'new_worktree' && selection.source.kind === 'workflow')
    );
    let workflowWorkspace: WorkflowWorkspaceSource | undefined;
    if (needsDefault) {
      const rootKey = workflowInvocationKey({ runId: params.runId, blockId: '$root', scope: [], attempt: 0 });
      const owner = await input.store.read(params.defaultWorkspaceOwner?.key ?? rootKey);
      if (!owner) return { ok: false, code: 'workspace_unavailable' };
      const resolved = await resolveForOwner(owner, defaultSelection, { kind: 'project_checkout' }, {},
        selection.kind === 'inherit' ? conversationWorkspace : undefined);
      if (!resolved.ok) return resolved;
      const recorded = await input.store.read(owner.key);
      workflowWorkspace = {
        descriptor: resolved.workspace,
        ...(recorded?.workspace?.creationIntent ? { creationIntent: recorded.workspace.creationIntent } : {}),
      };
    }
    // The accepted project itself has no mutable producer or creation slot.
    // The caller still verifies it here, then records it with input admission.
    const project = params.projectWorkspace?.descriptor ?? input.projectWorkspace;
    const publishWithAdmission = params.publishProjectWorkspaceWithAdmission === true
      && (params.invocation.blockKind === 'action' || params.invocation.blockKind === 'step')
      && !frameProject && !params.projectWorkspace?.creationIntent && !project.sourceInvocation
      && project.checkout?.kind !== 'git_worktree'
      && (selection.kind === 'project_checkout' || selection.kind === 'inherit' && defaultSelection.kind === 'project_checkout');
    const resolution = await resolveForOwner(params.invocation, selection,
      workflowWorkspace && selection.kind === 'inherit' ? { kind: 'project_checkout' } : defaultSelection,
      {
        ...(workflowWorkspace ? { workflowWorkspace } : {}),
        ...(workflowWorkspace && selection.kind === 'inherit' ? { inheritedWorkspace: workflowWorkspace } : {}),
      }, conversationWorkspace, frameProject, publishWithAdmission);
    return resolution.ok && publishWithAdmission ? { ...resolution, publishWithAdmission: true } : resolution;
  };
  const source = input.workspaceSource;
  return source ? params => runWithWorkspaceSourceDemand(source, () => resolve(params)) : resolve;
}
