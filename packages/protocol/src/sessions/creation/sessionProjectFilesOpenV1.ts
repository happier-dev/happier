import { SessionSpawnNewMachineActionInputV2Schema, type SessionSpawnNewInputV2 } from './sessionSpawnNewInputV2.js';
import { readSessionPlacementProjectFilesV1, type SessionPlacementSelectionV1, type SessionProjectFilesV1 } from './sessionPlacementSelectionV1.js';
import { SessionExecutionTargetV1Schema, type SessionExecutionTargetV1 } from './sessionExecutionTargetV1.js';
import type { SessionDirectoryIntentV1 } from './sessionDirectoryIntentV1.js';
import { SessionCreationKeyV1Schema, resolveSessionSpawnCreationKeyV1 } from './sessionCreationIdentityV1.js';
import { WorkspaceAddressV2Schema } from '../../workspaces/workspaceRefV1.js';
import { resolveWorkspaceSyncExecutionMachineIdV1 } from '../../workspaces/workspaceSyncTopology.js';
import { WorkspaceContentPolicyV1Schema, createDefaultWorkspaceContentPolicyV1 } from '../control/handoff/workspaceSyncSchemas.js';
import { computeCanonicalDomainSeparatedDigest } from '../../crypto/canonicalDigest.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import type { HostReviewedChildrenPlanV1 } from '../../actions/executor/types.js';
import type { ExternalActionExecutionAuthorizationV1, ReviewedActionChildHttpProofV1 } from '../../actions/externalActionApi.js';
import { computeActionInputApprovalDigestV1 } from '../../actions/actionInputApprovalDigestV1.js';
import { projectNativeJsonValueForTransport, sameStrictJsonValue } from '../../json/strictJsonValue.js';
import { OpenProjectInputV1Schema, type OpenProjectInputV1 } from '../../projects/openProjectV1.js';
import { RPC_METHODS } from '../../rpc/methods.js';
import type { ExternalActionTargetV1 } from '../../actions/externalActionTargetV1.js';
import { SESSION_SPAWN_NEW_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1 } from '../../actions/actionIds.js';
import type { WorkflowProjectTargetV1 } from '../../workflows/workflowWorkspaceV1.js';
import { isResolvedSessionProjectFilesV1 } from '../../machines/machineIsolationV1.js';

type ProjectFilesRoot = ExternalActionExecutionAuthorizationV1['binding'];

/** A Machine's home folder is where work starts by default. A start that only names it has chosen no folder to bring. */
export function namesMachineHomeFolderV1(directory: string): boolean {
  return directory.trim().replace(/[\\/]+$/, '') === '~';
}

/**
 * `projectFilesSource` is the folder somebody chose; without one a new computer starts without a folder. A Workflow
 * that names a way to bring its folder has named the folder itself, and an explicit repository is its own source.
 */
export function captureManagedWorkflowProjectFilesSourceV1(project: WorkflowProjectTargetV1): WorkflowProjectTargetV1 {
  const placement = project.sessionPlacement;
  if (placement?.kind !== 'preset') return project;
  if (placement.projectFiles?.kind === 'none') {
    const { projectFilesSource: _unused, ...withoutSource } = placement;
    return { ...project, sessionPlacement: withoutSource };
  }
  if (placement.projectFiles?.kind === 'git_clone' && isResolvedSessionProjectFilesV1(placement.projectFiles)) {
    const { projectFilesSource: _unused, ...repositoryPlacement } = placement;
    return { ...project, sessionPlacement: repositoryPlacement };
  }
  if (placement.projectFilesSource || !placement.projectFiles || namesMachineHomeFolderV1(project.directory)) return project;
  return { ...project, sessionPlacement: { ...placement, projectFilesSource: {
    target: { serverId: placement.homeId, machineId: project.machineId }, directory: project.directory,
  } } };
}

/** Send the guest address and the source it was asked to materialize. */
export function projectManagedWorkflowGuestProjectV1(project: WorkflowProjectTargetV1 | undefined, homeId: string, machineId: string) {
  const placement = project && captureManagedWorkflowProjectFilesSourceV1(project).sessionPlacement;
  if (placement?.kind !== 'preset' || placement.homeId !== homeId) return undefined;
  return { machineId, directory: '~', sessionPlacement: placement };
}

/** A Workflow's enrolled continuation retains the source placement in its signed target. */
export function readManagedWorkflowProjectFilesPlacementV1(binding: ProjectFilesRoot | undefined) {
  if (binding?.actionId !== WORKFLOW_RUN_START_ACTION_ID_V1 || !binding.managedContinuation?.controller
    || binding.target.kind !== 'machine' || binding.target.machineId !== binding.machineId) return undefined;
  const project = binding.target.project;
  return project?.machineId === binding.machineId && project.directory === '~'
    && project.sessionPlacement?.kind === 'preset' ? project.sessionPlacement : undefined;
}

export const SESSION_PROJECT_FILES_OPEN_CHILDREN_V1 = {
  source: { action: 'projects.open', role: 'session_project_files_source' },
  target: { action: 'projects.open', role: 'session_project_files_target' },
} as const;

/** Content demand is known from authoring intent before destination inheritance. */
export function sessionProjectFilesConsumeRequesterAccountContentV1(input: Pick<SessionSpawnNewInputV2,
  'sessionPlacement'> & Readonly<{ projectFiles?: SessionProjectFilesV1 }>): boolean {
  const { projectFiles, projectFilesSource } = readSessionPlacementProjectFilesV1(input.sessionPlacement, input.projectFiles);
  return projectFilesSource !== undefined || projectFiles?.kind === 'git_clone';
}

/** Placement's captured folder is the origin; the chosen execution Machine is never a substitute. */
export function needsEnrolledSessionProjectFilesOpenV1(input: Readonly<{
  placement?: SessionPlacementSelectionV1;
  /** Trusted birth default; an authored placement remains authoritative. */
  projectFiles?: SessionProjectFilesV1;
  executionTarget: SessionExecutionTargetV1;
  /** Where the start works. Only a new managed folder needs the files of a folder on the same computer. */
  directory?: SessionDirectoryIntentV1;
}>): boolean {
  const { projectFiles, projectFilesSource: source } = readSessionPlacementProjectFilesV1(input.placement, input.projectFiles);
  // A clone that names no repository takes the folder's own, so it needs a folder as well.
  if (projectFiles?.kind === 'git_clone') return source !== undefined || isResolvedSessionProjectFilesV1(projectFiles);
  return source !== undefined && ('workspace' in source || source.target.machineId !== input.executionTarget.machineId
    || source.target.serverId !== input.executionTarget.serverId
    || input.placement?.kind === 'machine' && input.placement.projectFiles?.kind === 'copy_once' && input.directory?.kind === 'managed');
}

export function buildSessionProjectFilesSourceOpenInputV1(placement: SessionPlacementSelectionV1,
  projectFiles?: SessionProjectFilesV1): OpenProjectInputV1 | null {
  const { projectFilesSource: source } = readSessionPlacementProjectFilesV1(placement, projectFiles);
  if (!source) return null;
  if ('workspace' in source) {
    const { workspace } = source;
    return OpenProjectInputV1Schema.parse({
      serverId: workspace.serverId, machineId: workspace.controller.machineId,
      source: { kind: 'workspace', workspaceId: workspace.workspaceId, checkout: workspace },
      materialization: { kind: 'attach' },
    });
  }
  return OpenProjectInputV1Schema.parse({
    ...source.target, source: { kind: 'folder', path: source.directory }, materialization: { kind: 'attach' },
  });
}

/**
 * The one source operand a saved Workflow may use for an unattended plain copy: the selected folder attachment and
 * its effective copy policy. Managed workspaces and clone-source opens have their own reviewed-child authority.
 */
export type SessionProjectFilesCopySourceOperandV1 = Readonly<{
  input: OpenProjectInputV1;
  projectFiles: Extract<SessionProjectFilesV1, { kind: 'copy_once' }>;
}>;

export function readSessionProjectFilesCopySourceOperandV1(input: Readonly<{
  placement?: SessionPlacementSelectionV1;
  /** Trusted preset default when the authored placement left this choice absent. */
  projectFiles?: SessionProjectFilesV1;
}>): SessionProjectFilesCopySourceOperandV1 | null {
  if (!input.placement) return null;
  const { projectFiles, projectFilesSource } = readSessionPlacementProjectFilesV1(input.placement, input.projectFiles);
  if (projectFiles?.kind !== 'copy_once' || !projectFilesSource || 'workspace' in projectFilesSource) return null;
  const source = buildSessionProjectFilesSourceOpenInputV1(input.placement, input.projectFiles);
  return source?.source.kind === 'folder' && source.materialization.kind === 'attach' && source.cloneSource === undefined
    ? { input: source, projectFiles }
    : null;
}

export function readSessionStartCopyPlacementAttachmentV1(placement?: SessionPlacementSelectionV1): OpenProjectInputV1 | null {
  if (placement?.kind !== 'machine' || placement.configuredSandbox || placement.projectFiles?.kind !== 'copy_once') return null;
  const attachment = buildSessionProjectFilesSourceOpenInputV1(placement);
  return attachment && attachment.serverId === placement.target.serverId && attachment.machineId !== placement.target.machineId
    ? attachment : null;
}

export const SessionStartCopySourceV1Schema = lazyZodSchema(() => z.strictObject({
  creationKey: SessionCreationKeyV1Schema, source: WorkspaceAddressV2Schema,
  target: SessionExecutionTargetV1Schema, contentPolicy: WorkspaceContentPolicyV1Schema,
}));
export type SessionStartCopySourceV1 = z.infer<typeof SessionStartCopySourceV1Schema>;

/** The source projection omits every receiving path, including any directory on the Start input. */
export function readSessionStartCopySourceV1(input: unknown, requestId: string): SessionStartCopySourceV1 | null {
  const parsed = SessionSpawnNewMachineActionInputV2Schema.safeParse(input);
  if (!parsed.success) return null;
  const { sessionPlacement, managedTargetPlacement, executionTarget } = parsed.data;
  if (managedTargetPlacement || !executionTarget || !sameStrictJsonValue(executionTarget, sessionPlacement?.kind === 'machine'
    ? sessionPlacement.target : undefined)) return null;
  return projectSessionStartCopyScopeV1(sessionPlacement, requestId, parsed.data.creationKey);
}

/** The Workflow selects both computers in its signed project placement. Its Run input cannot select either. */
export function readStartCopySourceV1(actionId: string, input: unknown, requestId: string,
  target?: ExternalActionTargetV1): SessionStartCopySourceV1 | null {
  if (actionId === SESSION_SPAWN_NEW_ACTION_ID_V1) return readSessionStartCopySourceV1(input, requestId);
  if (actionId !== WORKFLOW_RUN_START_ACTION_ID_V1 || target?.kind !== 'machine'
    || target.project?.machineId !== target.machineId || target.project.workspaceRefId) return null;
  const placement = target.project.sessionPlacement;
  if (placement?.kind !== 'machine' || placement.target.machineId !== target.machineId
    || placement.configuredSandbox || !placement.projectFilesSource || 'workspace' in placement.projectFilesSource) return null;
  return projectSessionStartCopyScopeV1(placement, requestId);
}

/** Project the already selected SOURCE for a Session's copy receipt or local Run admission. */
export function projectSessionStartCopyScopeV1(sessionPlacement: SessionPlacementSelectionV1 | undefined,
  requestId: string, selectedCreationKey?: string): SessionStartCopySourceV1 | null {
  const attachment = readSessionStartCopyPlacementAttachmentV1(sessionPlacement);
  const creationKey = resolveSessionSpawnCreationKeyV1(selectedCreationKey, requestId);
  if (!attachment || !creationKey || sessionPlacement?.kind !== 'machine' || sessionPlacement.projectFiles?.kind !== 'copy_once') return null;
  const source = attachment.source.kind === 'workspace' ? attachment.source.checkout
    : attachment.source.kind === 'folder' ? {
      serverId: attachment.serverId, machineId: attachment.machineId, rootPath: attachment.source.path,
      workspaceId: computeCanonicalDomainSeparatedDigest('happier.session-copy-source.v1', [requestId]),
    } : undefined;
  if (!source || resolveWorkspaceSyncExecutionMachineIdV1(source) !== attachment.machineId) return null;
  return { creationKey, source, target: sessionPlacement.target,
    contentPolicy: sessionPlacement.projectFiles.contentPolicy ?? createDefaultWorkspaceContentPolicyV1() };
}

/** Source attachment has its own Machine admission; destination spawn grants no source reads.
 * The creation of a Machine lists the steps of the Start it carries before that Machine has an address. */
export function sessionProjectFilesOpenChildrenV1(input: Pick<SessionSpawnNewInputV2, 'sessionPlacement'>
  & Partial<Pick<SessionSpawnNewInputV2, 'executionTarget'>> & Readonly<{ projectFiles?: SessionProjectFilesV1 }>): HostReviewedChildrenPlanV1['children'] {
  const { projectFiles: choice } = readSessionPlacementProjectFilesV1(input.sessionPlacement, input.projectFiles);
  if (choice?.kind === 'none') return [];
  const source = (choice?.kind !== 'git_clone' || !choice.source || !choice.branch) && input.sessionPlacement
    ? buildSessionProjectFilesSourceOpenInputV1(input.sessionPlacement) : null;
  return [
    ...(source ? [
      ...(choice?.kind !== 'git_clone' ? [{ ...SESSION_PROJECT_FILES_OPEN_CHILDREN_V1.source,
        input: projectNativeJsonValueForTransport(source) }] : []),
      ...(choice === undefined || choice.kind === 'git_clone' ? [{ ...SESSION_PROJECT_FILES_OPEN_CHILDREN_V1.source,
        input: projectNativeJsonValueForTransport({ ...source, cloneSource: true }) }] : []),
    ] : []),
    ...(sessionProjectFilesConsumeRequesterAccountContentV1(input)
      ? [{ ...SESSION_PROJECT_FILES_OPEN_CHILDREN_V1.target,
        ...(input.executionTarget ? { scopeInput: { ...input.executionTarget } } : {}) }] : []),
  ];
}

/** Source attachment spends the exact placement of an admitted Session or enrolled Workflow. */
export function readSessionProjectFilesSourceOpenChildRpcEffectV1(
  binding: ExternalActionExecutionAuthorizationV1['binding'] | undefined,
  method: string,
  reviewedChild?: ReviewedActionChildHttpProofV1,
): 'projects.open' | null {
  return (binding?.actionId === 'session.spawn_new' || readManagedWorkflowProjectFilesPlacementV1(binding) !== undefined)
    && method === RPC_METHODS.PROJECTS_OPEN
    && reviewedChild?.actionId === SESSION_PROJECT_FILES_OPEN_CHILDREN_V1.source.action
    && reviewedChild.role === SESSION_PROJECT_FILES_OPEN_CHILDREN_V1.source.role
    ? 'projects.open' : null;
}

/** Operand check when the relay/seal layer holds only the child input and proof. */
export function isSessionProjectFilesSourceOpenChildRecipientOperandV1(input: Readonly<{
  reviewedChild: ReviewedActionChildHttpProofV1 | undefined;
  machineId: string;
  params: unknown;
}>): boolean {
  const parsed = OpenProjectInputV1Schema.safeParse(input.params);
  return parsed.success
    && parsed.data.machineId === input.machineId
    && parsed.data.materialization.kind === 'attach'
    && input.reviewedChild !== undefined
    && input.reviewedChild.actionId === SESSION_PROJECT_FILES_OPEN_CHILDREN_V1.source.action
    && input.reviewedChild.role === SESSION_PROJECT_FILES_OPEN_CHILDREN_V1.source.role
    && computeActionInputApprovalDigestV1('projects.open', input.params) === input.reviewedChild.inputDigest;
}

/** Full root-to-child verification: exact reviewed attach operand on the root's named source Machine. */
export function isSessionProjectFilesSourceOpenChildInputV1(input: Readonly<{
  binding?: ProjectFilesRoot;
  rootInput: unknown;
  reviewedChild: ReviewedActionChildHttpProofV1 | undefined;
  machineId: string;
  params: unknown;
}>): boolean {
  if (!isSessionProjectFilesSourceOpenChildRecipientOperandV1(input)) return false;
  const workflow = readManagedWorkflowProjectFilesPlacementV1(input.binding);
  const root = workflow ? null : SessionSpawnNewMachineActionInputV2Schema.safeParse(input.rootInput);
  const placement = workflow ?? (root?.success ? root.data.sessionPlacement : undefined);
  if (!placement) return false;
  const expected = buildSessionProjectFilesSourceOpenInputV1(placement);
  const serverId = workflow ? input.binding?.serverIdentityId : root?.success ? root.data.executionTarget?.serverId : undefined;
  if (!expected || expected.machineId !== input.machineId || expected.serverId !== serverId) return false;
  const parsed = OpenProjectInputV1Schema.parse(input.params);
  const { projectFiles: choice } = readSessionPlacementProjectFilesV1(placement);
  if (choice?.kind === 'git_clone' && choice.source && choice.branch) return false;
  const allowed: OpenProjectInputV1[] = [];
  if (choice?.kind !== 'git_clone') allowed.push(expected);
  if (choice === undefined || choice.kind === 'git_clone') allowed.push({ ...expected, cloneSource: true });
  return allowed.some(candidate => sameStrictJsonValue(candidate, parsed, { omitUndefinedObjectMembers: true }));
}
