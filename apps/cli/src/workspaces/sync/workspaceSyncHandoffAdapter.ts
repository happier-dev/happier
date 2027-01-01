import { readWorkspaceTransferUnsupportedMessage } from '@/scm/workspace/workspaceTransferErrors';
import { type ManagedWorkspaceSync, type WorkspaceSyncCopyOnceV1 } from './workspaceSyncTypes';
import { validateWorkspaceSyncContentPolicy } from './workspaceSyncSettings';
import { isSharedProjectSourceSeed, resolveWorkspaceSyncSeedTransfer } from './workspaceSyncSeedTransfer';
import type {
  HandoffTargetReplacementApprovalV1, HandoffWorkspaceActionV1,
  WorkspaceSyncPrepareBetweenResultV1, WorkspaceSyncRelationshipV1, WorkspaceSyncStatusV1, WorkspaceRefV1,
} from '@happier-dev/protocol';
import type { WorkspaceSyncLocalAgentStreamOpen } from './workspaceSyncController';
import type { WorkspaceRootOwnershipHandle } from './workspaceSyncRootOwnership';
import {
  WorkspaceSyncPreparationRefusal,
  type MaterializedWorkspaceSyncEndpoints,
  type PreparedWorkspaceSyncRelationship,
  type WorkspaceSyncRelationshipOwner,
} from './workspaceSyncRelationshipOwner';
import { assertWorkspaceSyncStatusClean, prepareWorkspaceSyncRelationship, type WorkspaceSyncWorkerAdmittedRouteSnapshot } from './workspaceSyncPreparation';
import {
  type WorkspaceSyncHandoffPreparedV1,
  type WorkspaceSyncHandoffSettledV1, type HandoffTargetReplacementPreflightResultV1,
} from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { projectActionFailureCauseV1, readActionErrorCodeV1, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { WorkspaceSyncSourceContextV1 } from '@happier-dev/protocol/socketRpc';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { logger } from '@/ui/logger';
import { isPreviousFilesSetAside } from '@/scm/workspace/settleReplacedWorkspaceTarget';
import type { ScmBackendRegistry } from '@/scm/registry';
import { measureSessionLaunchPhase } from '@/session/creation/sessionLaunchTiming';
import type { StoredCredentials } from '@/persistence';
import type { ActiveProjectAccountRowsSnapshot, ProjectAccountSessionCustody } from '@/workspaces/projectAccountRows';
import type { HostRequesterExecutionIdentity } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import type { DaemonProjectCopyFiles, PrivateProjectNativeSync, PrivateProjectSyncEffectConfiguration, PrivateProjectSyncNetwork } from '@/workspaces/activation/privateProjectSyncEffect';
import type { WorkspaceSyncDeviceRowsCustody } from './workspaceSyncDeviceRows';
import type { WorkspaceSyncTargetPhaseDescriptor } from './workspaceSyncTargetAuthority';
import { workspaceAddressFromRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { isManagedWorkspaceRefV2, type ManagedWorkspaceRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { resolveWorkspaceSyncExecutionMachineIdV1, type WorkspaceSyncChildMachineFacts } from '@happier-dev/protocol/workspaces/workspaceSyncTopology';
import type { ManagedWorkspaceSyncTarget } from '@/machines/managed/acquire';
import type { WorkspaceManifest } from '@happier-dev/protocol/workspaces/manifestSchema';
import { deriveWorkspaceSyncRelationshipId } from '@happier-dev/protocol/workspaces/workspaceSyncAdmissionV1';
import {
  createWorkspaceSyncExecutionRegistry,
  sameAdmittedHandoffInput,
  type WorkspaceSyncExecutionRegistry,
} from './workspaceSyncExecutionRegistry';

/** Handoff's workspace integration seam; execution tracking lives in WorkspaceSyncExecutionRegistry. */
export type WorkspaceSyncHandoffAction = HandoffWorkspaceActionV1;

export type WorkspaceSyncPrivateExecution = Readonly<{
  /** Absent for the finite signed Project copy on a restricted receiver. */
  credentials?: StoredCredentials;
  accountRowsCustody: ProjectAccountSessionCustody;
  executionIdentity?: HostRequesterExecutionIdentity;
  nativeSync?: PrivateProjectNativeSync;
  sourceNativeSync?: PrivateProjectNativeSync;
  managedTarget?: Readonly<{
    workspace: ManagedWorkspaceRefV2;
    open(): Promise<Readonly<{ target: ManagedWorkspaceSyncTarget; native: PrivateProjectNativeSync; signal: AbortSignal }>>;
    close(): Promise<void>;
  }>;
  getSnapshot?: () => ActiveProjectAccountRowsSnapshot | null;
  replaceSnapshot?: (snapshot: ActiveProjectAccountRowsSnapshot) => Promise<void>;
  /** Present when an encrypted guest's device supplies this link's rows: the snapshot above is then their only copy here. */
  deviceRows?: WorkspaceSyncDeviceRowsCustody;
  readPreparedTargetEndpointId?: () => string | undefined;
  callTargetPhase?: (descriptor: WorkspaceSyncTargetPhaseDescriptor) => Promise<unknown>;
  bindTargetPhaseContext?: (context: RpcHandlerContext, relationship?: WorkspaceSyncRelationshipV1) => void | Promise<void>;
  recoverConflictResolutionHere?: (request: Parameters<PrivateProjectNativeSync['recoverConflictResolutionHere']>[0],
    signal?: AbortSignal) => ReturnType<PrivateProjectNativeSync['recoverConflictResolutionHere']>;
  recoverConflictResolutionAtTarget?: (request: Parameters<PrivateProjectNativeSync['recoverConflictResolutionHere']>[0],
    signal?: AbortSignal) => ReturnType<PrivateProjectNativeSync['recoverConflictResolutionHere']>;
  assertTransferCurrent(): Promise<void>;
  onSourceRootReleased?(): Promise<void>;
  retainRelationship?(relationshipId: string): Promise<void>;
  cleanupRefusedRelationshipCustody?(): Promise<void>;
  release(): Promise<void>;
}>;

export type PrepareWorkspaceSyncPrivateExecutionInput = Omit<WorkspaceSyncPrivateExecution, 'nativeSync' | 'getSnapshot'> & Readonly<{
  input: PrepareWorkspaceSyncHandoffInput;
  context?: RpcHandlerContext;
  snapshot: ActiveProjectAccountRowsSnapshot;
  placeCopyOnDaemon?: true;
  createNativeSync(input: Readonly<{ configuration: PrivateProjectSyncEffectConfiguration; network: PrivateProjectSyncNetwork;
    daemonFiles?: DaemonProjectCopyFiles }>): Promise<PrivateProjectNativeSync>;
}>;

export type RetainedWorkspaceSyncPrivateExecution = Readonly<{
  input: PrepareWorkspaceSyncHandoffInput;
  execution: WorkspaceSyncPrivateExecution;
  phase: 'open' | 'relationship';
  relationshipId?: string;
  bindRelationship?: (relationshipId: string, settledPhase?: 'relationship') => Promise<void>;
}>;

export type WorkspaceSyncPrivateWorkspaceResolution = Readonly<
  { kind: 'unowned' } | { kind: 'unavailable' } | { kind: 'resolved'; workspace: WorkspaceRefV1 }
>;

export type PrepareWorkspaceSyncHandoffInput = Readonly<{
  operationId: string;
  accountServerId?: string;
  sourceSessionId?: string;
  targetReplacementApproval?: HandoffTargetReplacementApprovalV1;
  targetReplacementApprovalReceiptId?: string;
  targetReplacementApprovalActionInput?: unknown;
  action: WorkspaceSyncHandoffAction;
  sourceMachineId: string;
  targetMachineId: string;
  targetManaged?: Pick<ManagedWorkspaceRefV2, 'managedId' | 'controller'>;
  sourceWorkspaceRefId?: string;
  managedCopySource?: ManagedWorkspaceRefV2;
  targetWorkspaceRefId?: string;
  sourceRootPath: string;
  targetRootPath: string;
  signal?: AbortSignal;
  onCopyStarted?: () => void;
  onTargetAbortFailure?: (error: unknown) => void;
  onEffectsIssued?: (phase: 'prepare' | 'finalize' | 'commit') => void;
}>;

export type WorkspaceSyncHandoffPrepared = Readonly<WorkspaceSyncHandoffPreparedV1>;
export type CommitWorkspaceSyncHandoffInput = Readonly<{
  operationId: string;
  prepared: WorkspaceSyncHandoffPrepared;
  signal?: AbortSignal;
  onCopyCleanupFailure?: (cause: ActionFailureCauseV1) => void;
}>;
export type WorkspaceSyncHandoffCommitted = Readonly<WorkspaceSyncHandoffSettledV1>;
export type FinalizeWorkspaceSyncHandoffInput = CommitWorkspaceSyncHandoffInput;
export type WorkspaceSyncHandoffFinalized = WorkspaceSyncHandoffCommitted;
export type AbortWorkspaceSyncHandoffInput = Readonly<{ operationId: string; prepared?: WorkspaceSyncHandoffPrepared; signal?: AbortSignal }>;

export type WorkspaceSyncManagedCopySource = Readonly<{
  workspace: ManagedWorkspaceRefV2;
  ownership: WorkspaceRootOwnershipHandle;
  openAgent: WorkspaceSyncLocalAgentStreamOpen;
}>;

type WorkspaceSyncHandoffExecutionBasis = Readonly<{
  input: PrepareWorkspaceSyncHandoffInput;
  snapshot: ActiveProjectAccountRowsSnapshot;
  childMachines: readonly WorkspaceSyncChildMachineFacts[];
  targetPreflight?: HandoffTargetReplacementPreflightResultV1;
}>;

export type WorkspaceSyncHandoffAdapterDeps = Readonly<{
  sync: ManagedWorkspaceSync;
  scmRegistry?: ScmBackendRegistry;
  executionRegistry?: WorkspaceSyncExecutionRegistry;
  preparePrivateExecution?: (input: PrepareWorkspaceSyncPrivateExecutionInput) => Promise<WorkspaceSyncPrivateExecution>;
  resolveRelationshipOwner?: (input: PrepareWorkspaceSyncHandoffInput, context?: RpcHandlerContext) => Promise<Pick<WorkspaceSyncRelationshipOwner, 'materializeEndpoints' | 'prepareCreate'>>;
  resolveExecutionInput?: (input: PrepareWorkspaceSyncHandoffInput, authority?: WorkspaceSyncSourceContextV1,
    context?: RpcHandlerContext) => Promise<WorkspaceSyncHandoffExecutionBasis>;
  /** Existing-relationship flush; the handoff's admitted context selects whose custody reaches the controller. */
  relationshipController?: Readonly<{
    flush(relationshipId: string, signal?: AbortSignal, context?: RpcHandlerContext): Promise<WorkspaceSyncStatusV1>;
  }>;
  prepareBetween?: (
    request: Readonly<{ sourceWorkspaceRefId: string; targetWorkspaceRefId: string }>,
    signal?: AbortSignal, context?: RpcHandlerContext,
    admittedRoute?: WorkspaceSyncWorkerAdmittedRouteSnapshot,
  ) => Promise<WorkspaceSyncPrepareBetweenResultV1>;
  relationshipOwner?: Pick<WorkspaceSyncRelationshipOwner, 'materializeEndpoints' | 'prepareCreate'>;
  bootstrap: (input: PrepareWorkspaceSyncHandoffInput, admittedInput?: PrepareWorkspaceSyncHandoffInput,
    authority?: WorkspaceSyncSourceContextV1, context?: RpcHandlerContext,
    basis?: WorkspaceSyncHandoffExecutionBasis, materializedEndpoints?: Pick<MaterializedWorkspaceSyncEndpoints, 'source' | 'target'>) => Promise<Readonly<{
    release(reason: 'abort' | 'commit'): Promise<void>;
    ownershipHandles?: readonly WorkspaceRootOwnershipHandle[];
    sourceWorkspace?: WorkspaceRefV1;
    targetWorkspace?: WorkspaceRefV1;
    managedCopySource?: WorkspaceSyncManagedCopySource;
    copyOnceBaseline?: WorkspaceManifest;
    copyOnceExcludedPaths?: readonly string[];
  }>>;
}>;

export interface WorkspaceSyncHandoffAdapter {
  readonly executionRegistry?: WorkspaceSyncExecutionRegistry;
  preparePrivateExecution?(input: PrepareWorkspaceSyncPrivateExecutionInput): Promise<WorkspaceSyncPrivateExecution>;
  retainPrivateExecution?(input: Readonly<{ input: PrepareWorkspaceSyncHandoffInput; execution: WorkspaceSyncPrivateExecution;
    phase?: RetainedWorkspaceSyncPrivateExecution['phase'] }>): void;
  bindPrivateExecutionRelationship?(operationId: string, relationshipId: string, settledPhase?: 'relationship'): Promise<void>;
  resolvePrivateExecution?(input: Readonly<{ operationId?: string; relationshipId?: string }>): RetainedWorkspaceSyncPrivateExecution | null;
  listPrivateExecutions?(): readonly RetainedWorkspaceSyncPrivateExecution[];
  resolvePrivateWorkspaceRef?(workspaceRefId: string, serverId: string, operationId?: string): WorkspaceSyncPrivateWorkspaceResolution;
  releasePrivateExecution?(operationId: string): Promise<void>;
  releaseAllPrivateExecutions?(): Promise<void>;
  resolvePreparedCopyWorkspaceRef?(operationId: string, workspaceRefId: string): WorkspaceRefV1 | null;
  resolvePreparedManagedCopySource?(operationId: string, workspaceRefId: string): WorkspaceSyncManagedCopySource | null;
  prepareBetween(request: Readonly<{ sourceWorkspaceRefId: string; targetWorkspaceRefId: string }>,
    signal?: AbortSignal, context?: RpcHandlerContext,
    admittedRoute?: WorkspaceSyncWorkerAdmittedRouteSnapshot): Promise<WorkspaceSyncPrepareBetweenResultV1>;
  prepare(input: PrepareWorkspaceSyncHandoffInput, authority?: WorkspaceSyncSourceContextV1,
    context?: RpcHandlerContext, options?: Readonly<{ checkGitSource: boolean }>): Promise<WorkspaceSyncHandoffPrepared>;
  finalize(input: FinalizeWorkspaceSyncHandoffInput): Promise<WorkspaceSyncHandoffFinalized>;
  commit(input: CommitWorkspaceSyncHandoffInput): Promise<WorkspaceSyncHandoffCommitted>;
  abort(input: AbortWorkspaceSyncHandoffInput): Promise<void>;
}

const adapterError = (code: string, message: string): Error => Object.assign(new Error(message), { code });

function copyPreparationRefusal(request: PrepareWorkspaceSyncHandoffInput, error: unknown): WorkspaceSyncPreparationRefusal | undefined {
  if (error instanceof WorkspaceSyncPreparationRefusal) return error;
  if (request.action.kind !== 'copy_once') return undefined;
  const code = readActionErrorCodeV1(error);
  if (!code) return undefined;
  const refusedBeforeEffect = error && typeof error === 'object' && 'effectAttempted' in error && error.effectAttempted === false;
  if (!refusedBeforeEffect && !(request.action.contentPolicy.contentOnly && code === 'workspace_root_in_use')) return undefined;
  return new WorkspaceSyncPreparationRefusal(code, {
    ok: false, errorCode: code, error: readWorkspaceTransferUnsupportedMessage(error) ?? code,
    ...(refusedBeforeEffect ? { effectAttempted: false } : {}),
    failureCause: projectActionFailureCauseV1(error, 'projects.open', { allowUnknownErrorCode: true }),
  });
}

/** One containing agent-free Open; the same adapter owns clean bytes, READY and commit custody. */
export async function materializeWorkspaceSyncForOpen(adapter: WorkspaceSyncHandoffAdapter, request: PrepareWorkspaceSyncHandoffInput,
  context?: RpcHandlerContext, authority?: WorkspaceSyncSourceContextV1): Promise<Pick<WorkspaceSyncHandoffPrepared, 'copyOnceBaseline' | 'copyOnceExcludedPaths'>
    & { copyCleanupFailure?: ActionFailureCauseV1 }> {
  const correlation = { operationId: request.operationId, managedId: request.targetManaged?.managedId };
  const prepared = await measureSessionLaunchPhase('workspace_sync_prepare', correlation, () =>
    adapter.prepare(request, authority, context, { checkGitSource: true })).catch((error: unknown) => {
    throw copyPreparationRefusal(request, error) ?? error;
  });
  request.onEffectsIssued?.('finalize');
  await measureSessionLaunchPhase('workspace_sync_finalize', correlation, () =>
    adapter.finalize({ operationId: request.operationId, prepared, signal: request.signal }));
  request.onEffectsIssued?.('commit');
  let copyCleanupFailure: ActionFailureCauseV1 | undefined;
  await measureSessionLaunchPhase('workspace_sync_commit', correlation, () =>
    adapter.commit({ operationId: request.operationId, prepared, signal: request.signal,
      onCopyCleanupFailure: cause => { copyCleanupFailure = cause; },
    }));
  return {
    ...(copyCleanupFailure ? { copyCleanupFailure } : {}),
    ...(prepared.copyOnceBaseline ? { copyOnceBaseline: prepared.copyOnceBaseline } : {}),
    ...(prepared.copyOnceExcludedPaths ? { copyOnceExcludedPaths: prepared.copyOnceExcludedPaths } : {}),
  };
}

type PreparedOperation = Readonly<{
  prepared: WorkspaceSyncHandoffPrepared;
  admittedInput: PrepareWorkspaceSyncHandoffInput;
  executionInput: PrepareWorkspaceSyncHandoffInput;
  fence?: Awaited<ReturnType<WorkspaceSyncHandoffAdapterDeps['bootstrap']>>;
  finalizedStatus?: WorkspaceSyncStatusV1;
  finalizedRoute?: Extract<WorkspaceSyncPrepareBetweenResultV1, { ok: true }>['traversed'];
  finalized?: boolean;
  /** Earlier files that wait beside the new link's folder; told once everything is settled. */
  setAside?: unknown;
  relationshipTransaction?: PreparedWorkspaceSyncRelationship;
  materializedEndpoints?: MaterializedWorkspaceSyncEndpoints;
  /** The admitted requester; the later phases reach the link's controller with it. */
  context?: RpcHandlerContext;
  hadPrivateExecution?: boolean;
}>;

export function sameExecutionWorkspace(input: Pick<PrepareWorkspaceSyncHandoffInput,
  'sourceWorkspaceRefId' | 'targetWorkspaceRefId' | 'sourceMachineId' | 'targetMachineId' | 'sourceRootPath' | 'targetRootPath' | 'targetManaged'>): boolean {
  return !input.targetManaged && input.sourceWorkspaceRefId !== undefined && input.sourceWorkspaceRefId === input.targetWorkspaceRefId
    && input.sourceMachineId === input.targetMachineId && input.sourceRootPath === input.targetRootPath;
}

function copyOnceInput(input: PrepareWorkspaceSyncHandoffInput): WorkspaceSyncCopyOnceV1 {
  if (input.action.kind !== 'copy_once') throw new Error('workspace sync action is not copy_once');
  if (!input.sourceWorkspaceRefId || !input.targetWorkspaceRefId) {
    throw adapterError('workspace_ref_not_ready', 'Workspace copy endpoints are unavailable');
  }
  return {
    v: 1, operationId: input.operationId, controllerMachineId: input.sourceMachineId,
    alphaWorkspaceRefId: input.sourceWorkspaceRefId, betaWorkspaceRefId: input.targetWorkspaceRefId,
    contentPolicy: validateWorkspaceSyncContentPolicy(input.action.contentPolicy),
    ...(input.action.exclusionCandidates ? { exclusionCandidates: input.action.exclusionCandidates } : {}),
  };
}

async function prepareLinkedRoute(deps: WorkspaceSyncHandoffAdapterDeps, input: PrepareWorkspaceSyncHandoffInput,
  context?: RpcHandlerContext): Promise<Extract<WorkspaceSyncPrepareBetweenResultV1, { ok: true }>['traversed']> {
  if (!deps.prepareBetween) throw adapterError('workspace_sync_unavailable', 'Linked workspace preparation is unavailable');
  if (!input.sourceWorkspaceRefId || !input.targetWorkspaceRefId) throw adapterError('workspace_ref_not_ready', 'Linked workspace endpoints are unavailable');
  const result = await deps.prepareBetween({
    sourceWorkspaceRefId: input.sourceWorkspaceRefId, targetWorkspaceRefId: input.targetWorkspaceRefId,
  }, input.signal, context);
  if (!result.ok) {
    const completedIds = result.completed.map(({ relationshipId }) => relationshipId);
    const partial = completedIds.length > 0;
    const message = partial
      ? `Some files synchronized through ${completedIds.join(' → ')}; ${result.blockedRelationshipId ?? 'the next link'} is blocked (${result.errorCode})`
      : `Workspace preparation stopped at ${result.blockedRelationshipId ?? result.errorCode}`;
    throw Object.assign(new Error(message), { code: partial ? 'workspace_sync_partial_route_blocked' : result.errorCode, details: result });
  }
  return result.traversed;
}

function buildSettledResult(
  operationId: string,
  prepared: WorkspaceSyncHandoffPrepared,
  status: WorkspaceSyncStatusV1 | undefined,
  traversed: WorkspaceSyncHandoffPrepared['traversed'],
): WorkspaceSyncHandoffSettledV1 {
  const action = prepared.action;
  return {
    kind: action.kind,
    operationId,
    ...(action.kind === 'relationship'
      ? { relationshipId: action.relationshipId, relationshipCreated: false }
      : action.kind === 'create_relationship' && prepared.relationshipId
        ? { relationshipId: prepared.relationshipId, relationshipCreated: prepared.relationshipCreated ?? true }
        : {}),
    ...(status === undefined ? {} : { status }),
    ...(traversed === undefined ? {} : { traversed }),
  };
}

export function createWorkspaceSyncHandoffAdapter(deps: WorkspaceSyncHandoffAdapterDeps): WorkspaceSyncHandoffAdapter {
  const preparedOperations = new Map<string, PreparedOperation>();
  const registry = deps.executionRegistry ?? createWorkspaceSyncExecutionRegistry();
  const relationshipControllerFor = (context?: RpcHandlerContext) => ({
    flush: (relationshipId: string, signal?: AbortSignal) => deps.relationshipController
      ? deps.relationshipController.flush(relationshipId, signal, context) : deps.sync.flush(relationshipId, signal),
  });

  const adapter: WorkspaceSyncHandoffAdapter = {
    executionRegistry: registry,
    async preparePrivateExecution(request) {
      if (!deps.preparePrivateExecution) throw adapterError('workspace_sync_unavailable', 'Private Sync execution is unavailable');
      const execution = await deps.preparePrivateExecution(request);
      registry.retain({ input: request.input, execution });
      return execution;
    },
    retainPrivateExecution: request => registry.retain(request),
    bindPrivateExecutionRelationship: (operationId, relationshipId, settledPhase) =>
      registry.bindRelationship(operationId, relationshipId, settledPhase),
    resolvePrivateExecution: request => registry.resolve(request),
    listPrivateExecutions: () => registry.list(),
    resolvePrivateWorkspaceRef: registry.resolveWorkspaceRef,
    releasePrivateExecution: operationId => registry.release(operationId),
    releaseAllPrivateExecutions: () => registry.releaseAll(),
    resolvePreparedManagedCopySource(operationId, workspaceRefId) {
      const source = preparedOperations.get(operationId)?.fence?.managedCopySource;
      return source?.workspace.id === workspaceRefId ? source : null;
    },
    resolvePreparedCopyWorkspaceRef(operationId, workspaceRefId) {
      const operation = preparedOperations.get(operationId);
      if (operation?.prepared.action.kind !== 'copy_once') return null;
      const source = operation.fence?.sourceWorkspace;
      const target = operation.fence?.targetWorkspace;
      if (source?.id === workspaceRefId) return source;
      return target?.id === workspaceRefId ? target : null;
    },
    async prepareBetween(request, signal, context, admittedRoute) {
      if (!deps.prepareBetween) throw adapterError('workspace_sync_unavailable', 'Linked workspace preparation is unavailable');
      signal?.throwIfAborted();
      return await deps.prepareBetween(request, signal, context, admittedRoute);
    },
    async prepare(input, authority, context, options) {
      input.signal?.throwIfAborted();
      const existingOperation = preparedOperations.get(input.operationId);
      if (existingOperation) {
        if (!sameAdmittedHandoffInput(existingOperation.admittedInput, input)) {
          throw adapterError('workspace_sync_operation_conflict', 'Workspace sync operation identity is already in use');
        }
        return existingOperation.prepared;
      }
      if (input.action.kind !== 'none' && (!input.sourceRootPath.trim() || !input.targetRootPath.trim())) {
        throw adapterError('workspace_root_unsafe', 'workspace_root_unsafe');
      }
      if (input.action.kind === 'copy_once') validateWorkspaceSyncContentPolicy(input.action.contentPolicy);
      const hadPrivateExecution = registry.hasOperation(input.operationId)
        || (input.action.kind === 'create_relationship'
          && registry.findByRelationshipId(deriveWorkspaceSyncRelationshipId(input.operationId)) !== null)
        || (input.action.kind === 'relationship'
          && registry.findByRelationshipId(input.action.relationshipId) !== null);
      try {
        const admittedInput = input;
        const execution = input.action.kind !== 'none' ? await deps.resolveExecutionInput?.(input, authority, context) : undefined;
        if (execution) input = execution.input;
        if (options?.checkGitSource && !input.managedCopySource && !sameExecutionWorkspace(input)
          && (input.action.kind === 'copy_once' || input.action.kind === 'create_relationship')
          && input.action.contentPolicy.selection === 'git_worktree') {
          const { inspectWorkspaceLocationWithScmWorkspace } = await import('@/scm/workspace/workspaceLocationInspection');
          const location = await inspectWorkspaceLocationWithScmWorkspace({ candidatePath: input.sourceRootPath,
            registry: deps.scmRegistry, includeHostingProviders: false, signal: input.signal });
          input.signal?.throwIfAborted();
          if (location?.workspaceLocationScm?.provider !== 'git' || !location.checkoutProviderKinds.includes('git_worktree')) {
            throw Object.assign(new Error('The source folder is not a Git checkout. Choose All files and try again.'),
              { code: 'git_selection_unavailable', effectAttempted: false });
          }
        }
        if (options?.checkGitSource && !input.managedCopySource && !input.targetManaged
          && input.sourceMachineId !== input.targetMachineId && input.action.kind === 'copy_once' && input.action.contentPolicy.selection === 'all_files'
          && !input.action.contentPolicy.contentOnly && !isSharedProjectSourceSeed(input.action.contentPolicy.selection, context)) {
          const { assertSelectedWorkspaceRepositoriesPortable } = await import('@/scm/workspace/workspaceTransferResolution');
          await assertSelectedWorkspaceRepositoriesPortable({
            sourcePath: input.sourceRootPath,
            workspaceTransfer: resolveWorkspaceSyncSeedTransfer(input.action.contentPolicy),
            registry: deps.scmRegistry,
          });
          input.signal?.throwIfAborted();
        }
        const relationshipOwner = input.action.kind === 'create_relationship'
          || input.action.kind === 'copy_once' && (!input.sourceWorkspaceRefId || !input.targetWorkspaceRefId)
          ? await deps.resolveRelationshipOwner?.(input, context) ?? deps.relationshipOwner : undefined;
        if (input.action.kind === 'create_relationship') {
          if (!relationshipOwner) throw adapterError('workspace_sync_unavailable', 'Workspace relationship owner is unavailable');
          const accountServerId = input.accountServerId?.trim();
          if (!accountServerId) throw adapterError('workspace_ref_not_ready', 'Workspace relationship Account Home is unavailable');
          input.onEffectsIssued?.('prepare');
          const relationshipTransaction = await relationshipOwner.prepareCreate({
            operationId: input.operationId, serverId: accountServerId,
            // A new target folder joins its source's Project.
            purpose: 'project_files',
            sourceMachineId: input.sourceMachineId, sourceRootPath: input.sourceRootPath,
            ...(input.managedCopySource ? { sourceAddress: workspaceAddressFromRefV2(input.managedCopySource) } : {}),
            ...(input.targetManaged ? { targetManaged: input.targetManaged } : { targetMachineId: input.targetMachineId }),
            targetRootPath: input.targetRootPath,
            ...(input.sourceWorkspaceRefId ? { sourceWorkspaceRefId: input.sourceWorkspaceRefId } : {}),
            ...(input.targetWorkspaceRefId ? { targetWorkspaceRefId: input.targetWorkspaceRefId } : {}),
            mode: input.action.mode, contentPolicy: validateWorkspaceSyncContentPolicy(input.action.contentPolicy),
            targetBootstrap: 'materialize_from_source_workspace',
            ...(input.targetReplacementApproval ? {
              targetReplacementApproval: input.targetReplacementApproval,
              targetReplacementApprovalActionInput: input.targetReplacementApprovalActionInput,
            } : {}),
            ...(input.targetReplacementApprovalReceiptId ? { targetReplacementApprovalReceiptId: input.targetReplacementApprovalReceiptId } : {}),
            flushBeforeCommit: true, ...(input.signal ? { signal: input.signal } : {}), ...(context ? { requesterContext: context } : {}),
          });
          let preparedStatus: WorkspaceSyncStatusV1;
          try {
            preparedStatus = assertWorkspaceSyncStatusClean(relationshipTransaction.status);
          } catch (error) {
            try { await relationshipTransaction.abort(); } catch (cleanupError) {
              throw new AggregateError([error, cleanupError], 'Workspace relationship preparation failed and cleanup is pending');
            }
            throw error;
          }
          const prepared: WorkspaceSyncHandoffPrepared = {
            kind: input.action.kind, operationId: input.operationId,
            relationshipId: relationshipTransaction.relationship.relationshipId,
            relationshipCreated: !relationshipTransaction.reused, action: input.action, status: preparedStatus,
          };
          preparedOperations.set(input.operationId, { prepared, admittedInput, executionInput: input, relationshipTransaction, hadPrivateExecution });
          return prepared;
        }
        let effectiveInput = input;
        if (input.action.kind !== 'none' && typeof deps.bootstrap !== 'function') {
          throw adapterError('workspace_sync_unavailable', 'Workspace sync bootstrap authority is unavailable');
        }
        let materializedEndpoints: MaterializedWorkspaceSyncEndpoints | undefined;
        if (input.action.kind === 'copy_once' && (!input.sourceWorkspaceRefId || !input.targetWorkspaceRefId)) {
          const accountServerId = input.accountServerId?.trim();
          if (!relationshipOwner || !accountServerId) throw adapterError('workspace_ref_not_ready', 'Workspace copy Account Home is unavailable');
          input.onEffectsIssued?.('prepare');
          const endpoints = await relationshipOwner.materializeEndpoints({
            serverId: accountServerId, purpose: 'project_files', sourceMachineId: input.sourceMachineId, sourceRootPath: input.sourceRootPath,
            ...(input.managedCopySource ? { sourceAddress: workspaceAddressFromRefV2(input.managedCopySource) } : {}),
            ...(input.targetManaged ? { targetManaged: input.targetManaged } : { targetMachineId: input.targetMachineId }),
            targetRootPath: input.targetRootPath,
            ...(input.sourceWorkspaceRefId ? { sourceWorkspaceRefId: input.sourceWorkspaceRefId } : {}),
            ...(input.targetWorkspaceRefId ? { targetWorkspaceRefId: input.targetWorkspaceRefId } : {}),
            ...(input.signal ? { signal: input.signal } : {}),
          });
          materializedEndpoints = endpoints;
          effectiveInput = { ...input, sourceWorkspaceRefId: endpoints.source.id, targetWorkspaceRefId: endpoints.target.id };
        }
        const sameWorkspace = (input.action.kind === 'linked_workspace' || input.action.kind === 'copy_once') && sameExecutionWorkspace(input);
        let fence: PreparedOperation['fence'];
        if (input.action.kind !== 'none' && !sameWorkspace) {
          input.onEffectsIssued?.('prepare');
          try {
            fence = await deps.bootstrap(effectiveInput, admittedInput, authority, context, execution, materializedEndpoints);
          } catch (error) {
            const failure = copyPreparationRefusal(input, error) ?? error;
            if (materializedEndpoints) await materializedEndpoints.withdrawTarget(failure);
            throw failure;
          }
        }
        try {
          if (input.action.kind === 'copy_once' && fence?.targetWorkspace) {
            const target = fence.targetWorkspace;
            effectiveInput = {
              ...effectiveInput, targetWorkspaceRefId: target.id,
              targetMachineId: resolveWorkspaceSyncExecutionMachineIdV1(target), targetRootPath: target.rootPath,
              targetManaged: isManagedWorkspaceRefV2(target) ? { managedId: target.managedId, controller: target.controller } : undefined,
            };
          }
          const status = input.action.kind === 'relationship'
            ? await prepareWorkspaceSyncRelationship(relationshipControllerFor(context), input.action.relationshipId, input.signal)
            : undefined;
          const traversed = input.action.kind === 'linked_workspace'
            ? await prepareLinkedRoute(deps, admittedInput, context)
            : undefined;
          const prepared: WorkspaceSyncHandoffPrepared = {
            kind: input.action.kind, operationId: input.operationId, action: input.action,
            ...(input.action.kind === 'copy_once' && fence?.copyOnceBaseline ? { copyOnceBaseline: fence.copyOnceBaseline } : {}),
            ...(input.action.kind === 'copy_once' && fence?.copyOnceExcludedPaths ? { copyOnceExcludedPaths: fence.copyOnceExcludedPaths } : {}),
            ...(input.action.kind === 'relationship' ? { relationshipId: input.action.relationshipId, relationshipCreated: false } : {}),
            ...(status === undefined ? {} : { status }),
            ...(traversed === undefined ? {} : { traversed }),
          };
          preparedOperations.set(input.operationId, {
            prepared, admittedInput, executionInput: effectiveInput, hadPrivateExecution,
            ...(fence ? { fence } : {}), ...(context ? { context } : {}),
            ...(materializedEndpoints ? { materializedEndpoints } : {}),
          });
          return prepared;
        } catch (error) {
          try { await fence?.release('abort'); } catch (cleanupError) {
            logger.warnLocalFile('[Workspace Sync] Refused target custody release failed', { failureCause: projectActionFailureCauseV1(cleanupError) });
          }
          throw error;
        }
      } catch (error) {
        const retained = registry.getByOperationId(input.operationId);
        const confirmedRefusal = error instanceof WorkspaceSyncPreparationRefusal;
        if (!hadPrivateExecution && !preparedOperations.has(input.operationId)
          && retained !== null && (!retained.relationshipId || confirmedRefusal)) {
          try {
            await registry.release(input.operationId);
            if (confirmedRefusal && !input.signal?.aborted) await retained.execution.cleanupRefusedRelationshipCustody?.();
          } catch (cleanupError) {
            logger.warnLocalFile('[Workspace Sync] Refused private execution cleanup failed', { failureCause: projectActionFailureCauseV1(cleanupError) });
          }
        }
        throw error;
      }
    },
    async finalize(input) {
      input.signal?.throwIfAborted();
      const operation = preparedOperations.get(input.operationId);
      if (!operation && input.prepared.action.kind !== 'none') {
        throw adapterError('workspace_sync_prepare_missing', 'Workspace sync preparation authority is unavailable');
      }
      const prepared = operation?.prepared ?? input.prepared;
      const preparedInput = operation?.executionInput;
      try {
        let status = prepared.status;
        let traversed = prepared.traversed;
        if (prepared.action.kind === 'copy_once') {
          if (!preparedInput) throw adapterError('workspace_sync_prepare_missing', 'Workspace sync preparation authority is unavailable');
          const { isSharedProjectSourceSeed } = await import('./workspaceSyncSeedTransfer');
          const seededCopy = prepared.copyOnceBaseline !== undefined
            && (prepared.action.contentPolicy.contentOnly || isSharedProjectSourceSeed(prepared.action.contentPolicy.selection, operation?.context));
          if (!seededCopy && !sameExecutionWorkspace(preparedInput)) {
            operation?.admittedInput.onCopyStarted?.();
            status = assertWorkspaceSyncStatusClean(await deps.sync.copyOnce(copyOnceInput(preparedInput), input.signal, operation?.fence?.ownershipHandles));
          }
        } else if (prepared.action.kind === 'relationship' && prepared.action.flushBeforeCommit) {
          status = await prepareWorkspaceSyncRelationship(relationshipControllerFor(operation?.context),
            prepared.action.relationshipId, input.signal);
        } else if (prepared.action.kind === 'create_relationship' && prepared.relationshipId) {
          status = await prepareWorkspaceSyncRelationship(deps.sync, prepared.relationshipId, input.signal);
        } else if (prepared.action.kind === 'linked_workspace') {
          if (!preparedInput) throw adapterError('workspace_sync_prepare_missing', 'Workspace sync preparation authority is unavailable');
          traversed = await prepareLinkedRoute(deps, operation!.admittedInput, operation!.context);
        }
        let setAside: unknown;
        await operation?.relationshipTransaction?.commit().catch((error: unknown) => {
          if (!isPreviousFilesSetAside(error)) throw error;
          setAside = error;
        });
        if (operation) preparedOperations.set(input.operationId, { ...operation, finalized: true, setAside, finalizedStatus: status, finalizedRoute: traversed });
        return buildSettledResult(input.operationId, prepared, status, traversed);
      } finally {
        const retained = registry.getByOperationId(input.operationId);
        if (retained?.relationshipId) await registry.bindRelationship(input.operationId, retained.relationshipId, 'relationship');
      }
    },
    async commit(input) {
      input.signal?.throwIfAborted();
      const operation = preparedOperations.get(input.operationId);
      const prepared = operation?.prepared ?? input.prepared;
      if (prepared.action.kind !== 'none' && !operation) {
        throw adapterError('workspace_sync_prepare_missing', 'Workspace sync preparation authority is unavailable');
      }
      if (prepared.action.kind !== 'none' && !operation?.finalized) {
        throw adapterError('workspace_sync_finalize_missing', 'Workspace sync finalization is required before target resume');
      }
      let setAside = operation?.setAside;
      await operation?.fence?.release('commit').catch((error: unknown) => {
        if (isPreviousFilesSetAside(error)) {
          setAside = error;
        } else if (prepared.action.kind === 'copy_once' && input.onCopyCleanupFailure) {
          input.onCopyCleanupFailure(projectActionFailureCauseV1(error, 'workspace_sync.target.release', { allowUnknownErrorCode: true }));
        } else {
          throw error;
        }
      });
      if (prepared.relationshipId) await registry.bindRelationship(input.operationId, prepared.relationshipId, 'relationship');
      else if (!operation?.hadPrivateExecution
        || (!operation.fence && registry.getByOperationId(input.operationId)?.execution.onSourceRootReleased)) {
        // A no-op handoff has no source fence to retire its finite return stage.
        await registry.release(input.operationId);
      }
      preparedOperations.delete(input.operationId);
      // Everything is settled; what waits beside the folder is the one thing left to tell.
      if (setAside) throw setAside;
      return buildSettledResult(input.operationId, prepared, operation?.finalizedStatus ?? prepared.status, operation?.finalizedRoute ?? prepared.traversed);
    },
    async abort(input) {
      const operation = preparedOperations.get(input.operationId);
      const cleanup = await Promise.allSettled([
        ...(operation?.prepared.action.kind === 'copy_once' && !sameExecutionWorkspace(operation.executionInput) ? [deps.sync.terminate(input.operationId)] : []),
        ...(operation?.relationshipTransaction ? [operation.relationshipTransaction.abort()] : []),
        ...(operation?.fence ? [operation.fence.release('abort')] : []),
      ]);
      // An aborted copy takes the folder it added out of the list again, as an aborted link does. The release above still reads it.
      if (operation?.materializedEndpoints) cleanup.push(...await Promise.allSettled([operation.materializedEndpoints.withdrawTarget(null)
        .catch((error: unknown) => { if (error !== null) throw error; })]));
      const failures = cleanup.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1) throw new AggregateError(failures, 'Workspace handoff abort cleanup failed');
      if (!operation?.hadPrivateExecution) await registry.release(input.operationId);
      preparedOperations.delete(input.operationId);
    },
  };
  return adapter;
}
