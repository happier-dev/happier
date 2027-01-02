import { readWorkspaceSyncSeedProofKindV1 } from '../actions/actionIds.js';
import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { SocketRpcMachineAdmissionContextV1Schema } from '../machines/machineAccessV1.js';
import { DevcontainerChildProjectionV1Schema } from '../machines/managed/devcontainerV1.js';
import { ManagedControllerV1Schema } from '../machines/managed/managedMachineV1.js';
import { OpenProjectInputV1Schema } from '../projects/openProjectV1.js';
import { isProjectWorkspaceSyncOpenActionV1, isProjectWorkspaceSyncPreparationActionV1 } from '../actions/projectActionIdsV1.js';
import { PROJECT_ACTION_INPUT_SCHEMAS_V1 } from '../actions/projectActionFamily.js';
import { DaemonLocalServiceLauncherStartRequestV1Schema } from '../local/services/launcher/v1.js';
import { ProjectServiceRelocateInputV1Schema } from './projectServiceRelocationV1.js';
import type { ExternalActionExecutionAuthorizationBindingV1 } from '../actions/externalActionApi.js';
import type { OpenProjectInputV1 } from '../projects/openProjectV1.js';
import type { WorkspaceSyncRelationshipCreateActionInputV1 } from '../sessions/control/handoff/workspaceSyncSchemas.js';
import type { HandoffWorkspaceActionV1 } from '../sessions/control/handoff/workspaceSyncSchemas.js';
import type { ManagedWorkspaceRefV2, WorkspaceAddressV2 } from './workspaceRefV1.js';
import type { ExternalActionTargetV1 } from '../actions/externalActionTargetV1.js';
import { SESSION_SPAWN_NEW_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1 } from '../actions/actionIds.js';
import { isOriginalExternalActionCustody, readExternalActionBindingAuthority } from '../actions/externalActionBindingAuthority.js';
import { sameStrictJsonValue } from '../json/strictJsonValue.js';
import { readStartCopySourceV1, type SessionStartCopySourceV1 } from '../sessions/creation/sessionProjectFilesOpenV1.js';
import { resolveWorkspaceSyncExecutionMachineIdV1 } from './workspaceSyncTopology.js';

export { deriveWorkspaceSyncRelationshipId } from './workspaceSyncRelationshipIdentity.js';

const id = () => z.string().check(z.minLength(1));
/** Home-readable identifiers only; checkout paths and Action content remain sealed. */
export const WorkspaceSyncAdmissionInputV1Schema = lazyZodSchema(() => z.strictObject({
  sourceMachineId: id(), sourceWorkspaceRefId: id(),
  relationshipId: z.optional(id()),
}));
export type WorkspaceSyncAdmissionInputV1 = z.infer<typeof WorkspaceSyncAdmissionInputV1Schema>;

/** Home-produced source custody and native mapping, never a Machine row or credential. */
export const WorkspaceSyncAdmissionV1Schema = lazyZodSchema(() => z.strictObject({
  relationshipId: id(), sourceWorkspaceRefId: id(),
  source: SocketRpcMachineAdmissionContextV1Schema,
  child: z.optional(z.strictObject({ projection: DevcontainerChildProjectionV1Schema,
    controller: ManagedControllerV1Schema })),
}));
export type WorkspaceSyncAdmissionV1 = z.infer<typeof WorkspaceSyncAdmissionV1Schema>;

export function readOwnedWorkflowSessionCopyRootV1(binding: ExternalActionExecutionAuthorizationBindingV1) {
  const origin = binding.workflowActionOrigin;
  const start = binding.workflowSessionStartAdmission;
  return binding.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1 && binding.target.kind === 'machine'
    && binding.target.machineId === binding.machineId && !binding.managedContinuation
    && 'authentication' in binding && (binding.authentication.kind === 'account' || binding.authentication.kind === 'terminal')
    && !binding.startedByApiTokenId && !binding.sessionActionOrigin
    && binding.accountId === binding.custodianAccountId && readExternalActionBindingAuthority(binding) === 'account_automation'
    && origin?.sessionStartLeaf && start?.requesterOwnsPublisher && start.publisherMachineId !== binding.machineId
    ? { runId: origin.runId, invocationId: origin.sessionStartLeaf.invocationId, publisherMachineId: start.publisherMachineId }
    : undefined;
}

function readPresentWorkflowStartCopyScopeV1(binding: ExternalActionExecutionAuthorizationBindingV1): SessionStartCopySourceV1 | null {
  if (binding.actionId !== WORKFLOW_RUN_START_ACTION_ID_V1 || binding.restrictedTarget
    || !('authentication' in binding) || binding.authentication.kind !== 'account'
    || !isOriginalExternalActionCustody(binding) || binding.startedByApiTokenId || binding.homeMcp
    || binding.nativeCredentialSpawnChild || binding.approvalDecisionAdmission) return null;
  const scope = readStartCopySourceV1(binding.actionId, undefined, binding.requestId, binding.target);
  return scope?.target.machineId === binding.machineId && scope.target.serverId === binding.serverIdentityId ? scope : null;
}

export function isSessionCopyRootV1(binding: ExternalActionExecutionAuthorizationBindingV1): boolean {
  return readPresentWorkflowStartCopyScopeV1(binding) !== null
    || readOwnedWorkflowSessionCopyRootV1(binding) !== undefined
    || (binding.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1
      && binding.accountId !== binding.custodianAccountId && binding.target.kind === 'machine'
      && binding.machineId === binding.target.machineId && !binding.managedContinuation
      && readExternalActionBindingAuthority(binding) === 'present_user');
}

/** The one signed Session source admission. Its actor and custodian are the requester. */
export function readSessionCopyAdmissionV1(binding: ExternalActionExecutionAuthorizationBindingV1 | undefined): WorkspaceSyncAdmissionV1 | undefined {
  if (!binding) return undefined;
  const admission = binding.workspaceSyncAdmission;
  const workflow = readOwnedWorkflowSessionCopyRootV1(binding);
  const pressed = readPresentWorkflowStartCopyScopeV1(binding);
  return admission && (binding.actionId === WORKFLOW_RUN_START_ACTION_ID_V1 ? pressed !== null : isSessionCopyRootV1(binding)) && !admission.child
    && (!workflow || admission.source.machineId === workflow.publisherMachineId)
    && (!pressed || admission.source.machineId === resolveWorkspaceSyncExecutionMachineIdV1(pressed.source)
      && admission.sourceWorkspaceRefId === pressed.source.workspaceId)
    && admission.source.role === 'manage' && admission.source.actorAccountId === binding.accountId
    && admission.source.custodianAccountId === binding.accountId
    && admission.source.machineId !== binding.machineId ? admission : undefined;
}

/** The destination supplies its own write path. Once opened, the sealed read scope decides the other fields. */
export function matchesSessionCopyMaterializationV1(scope: SessionStartCopySourceV1, value: unknown): boolean {
  const request = OpenProjectInputV1Schema.safeParse(value);
  if (!request.success) return false;
  const { machineId, serverId, source, materialization } = request.data;
  return machineId === scope.target.machineId && serverId === scope.target.serverId
    && source.kind === 'workspace' && source.workspaceId === scope.source.workspaceId
    && sameStrictJsonValue(source.checkout, scope.source)
    && materialization.kind === 'sync' && !materialization.targetManaged
    && materialization.workspaceAction.kind === 'copy_once'
    // The packet names no exclusions, so the destination can't ask about file names with them.
    && materialization.workspaceAction.exclusionCandidates === undefined
    && sameStrictJsonValue(materialization.workspaceAction.contentPolicy, scope.contentPolicy);
}

/** Correspondence only: the RPC ingress already authenticated the signed binding. */
export function readWorkspaceSyncSourceAdmissionV1(binding: ExternalActionExecutionAuthorizationBindingV1,
  expected: Readonly<{ serverId: string; relationshipId: string; machineId: string; workspaceRefId?: string }>): WorkspaceSyncAdmissionV1 | null {
  const admitted = binding.workspaceSyncAdmission;
  return admitted && (isProjectWorkspaceSyncOpenActionV1(binding.actionId) || isProjectWorkspaceSyncPreparationActionV1(binding.actionId)
      || readSessionCopyAdmissionV1(binding) !== undefined)
    && binding.serverIdentityId === expected.serverId && admitted.source.machineId === expected.machineId
    && admitted.relationshipId === expected.relationshipId
    && (expected.workspaceRefId === undefined || admitted.sourceWorkspaceRefId === expected.workspaceRefId) ? admitted : null;
}

/**
 * Add Machine into a Can use destination: Project Open Sync of the source Workspace on the destination.
 * The source checkout names the source Machine Home admits as SOURCE; a workspace-only Open would
 * name the destination instead (R126S3).
 */
export function buildWorkspaceSyncDestinationOpenInputV1(input: Readonly<{
  serverId: string;
  source: WorkspaceAddressV2;
  link: Pick<WorkspaceSyncRelationshipCreateActionInputV1, 'targetMachineId' | 'targetPath' | 'mode' | 'contentPolicy'>;
}>): OpenProjectInputV1 {
  return buildWorkspaceSyncMaterializationOpenInputV1({ serverId: input.serverId, source: input.source,
    targetMachineId: input.link.targetMachineId, targetPath: input.link.targetPath,
    workspaceAction: { kind: 'create_relationship', mode: input.link.mode,
      contentPolicy: input.link.contentPolicy, flushBeforeCommit: true } });
}

/** The same source-checkout envelope admits finite Session copies and persistent Project links. */
export function buildWorkspaceSyncMaterializationOpenInputV1(input: Readonly<{
  serverId: string;
  source: WorkspaceAddressV2;
  targetMachineId: string;
  targetManaged?: Pick<ManagedWorkspaceRefV2, 'managedId' | 'controller'>;
  targetPath: string;
  workspaceAction: Extract<HandoffWorkspaceActionV1, { kind: 'copy_once' | 'create_relationship' | 'relationship' }>;
}>): OpenProjectInputV1 {
  return OpenProjectInputV1Schema.parse({
    serverId: input.serverId, machineId: input.targetMachineId,
    source: { kind: 'workspace', workspaceId: input.source.workspaceId, checkout: input.source },
    materialization: { kind: 'sync', targetPath: input.targetPath, workspaceAction: input.workspaceAction,
      ...(input.targetManaged ? { targetManaged: input.targetManaged } : {}) },
  });
}

/** The caller first checks that the source computer, and a Full destination, publish their operation capabilities. */
export function projectSessionStartCopyAdmissionInputV1(
  actionId: string, input: unknown, requestId: string, target?: ExternalActionTargetV1,
): WorkspaceSyncAdmissionInputV1 | undefined {
  const scope = readStartCopySourceV1(actionId, input, requestId, target);
  return scope ? { sourceMachineId: resolveWorkspaceSyncExecutionMachineIdV1(scope.source),
    sourceWorkspaceRefId: scope.source.workspaceId } : undefined;
}

export function projectWorkspaceSyncAdmissionInputV1(actionId: string, input: unknown): WorkspaceSyncAdmissionInputV1 | undefined {
  if (isProjectWorkspaceSyncPreparationActionV1(actionId)) {
    if (actionId === 'projects.service.relocate') {
      const parsed = ProjectServiceRelocateInputV1Schema.safeParse(input);
      return parsed.success
        ? { sourceMachineId: parsed.data.sourceMachineId, sourceWorkspaceRefId: parsed.data.workspace.refId } : undefined;
    }
    const parsed = actionId === 'localServices.launcher.start'
      ? DaemonLocalServiceLauncherStartRequestV1Schema.safeParse(input)
      : PROJECT_ACTION_INPUT_SCHEMAS_V1[actionId].safeParse(input);
    if (!parsed.success || !parsed.data.workspace) return undefined;
    return { sourceMachineId: parsed.data.workspace.machineId, sourceWorkspaceRefId: parsed.data.workspace.workspaceId };
  }
  if (!isProjectWorkspaceSyncOpenActionV1(actionId)) return undefined;
  const parsed = OpenProjectInputV1Schema.safeParse(input);
  if (!parsed.success || parsed.data.materialization.kind !== 'sync') return undefined;
  const source = parsed.data.source;
  const action = parsed.data.materialization.workspaceAction;
  if (source.kind === 'workspace') {
    // Workspace-only names a source on the opening Machine (released same-Machine worker copy,
    // a0ef8b30543); a source on another Machine carries its checkout.
    return { sourceMachineId: source.checkout ? resolveWorkspaceSyncExecutionMachineIdV1(source.checkout) : parsed.data.machineId,
      sourceWorkspaceRefId: source.checkout?.workspaceId ?? source.workspaceId,
      ...(action.kind === 'relationship' ? { relationshipId: action.relationshipId } : {}) };
  }
  if (source.kind !== 'source' || !source.checkout) return undefined;
  return { sourceMachineId: resolveWorkspaceSyncExecutionMachineIdV1(source.checkout), sourceWorkspaceRefId: source.checkout.workspaceId,
    ...(action.kind === 'relationship' ? { relationshipId: action.relationshipId } : {}) };
}

/** Only the Home-admitted Session copy can use a Session start to prepare a seed. */
export function readWorkspaceSyncAdmissionSeedProofKindV1(binding: ExternalActionExecutionAuthorizationBindingV1 | undefined) {
  return readSessionCopyAdmissionV1(binding) ? 'project_source' : readWorkspaceSyncSeedProofKindV1(binding?.actionId);
}
