import { randomBytes } from 'node:crypto';
import { computeWorkspaceSyncPolicyDigest as computeCanonicalWorkspaceSyncPolicyDigest } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import type { WorkspaceSyncConflictResolutionResultV1, WorkspaceSyncConflictResolutionV1, ReadWorkspaceSyncFileResultV1, ReadWorkspaceSyncFileV1, WorkspaceContentPolicyV1, WorkspaceSyncConflictPageRequestV1, WorkspaceSyncConflictPageV1, WorkspaceSyncConflictInspectRpcRequestV1, WorkspaceSyncConflictInspectRpcResultV1, WorkspaceSyncCopyOnceV1, WorkspaceSyncRelationshipV1, WorkspaceSyncRelationshipsListRpcRequestV1, WorkspaceSyncRelationshipsListRpcResultV1, WorkspaceSyncStatusV1, HandoffTargetReplacementApprovalV1 } from '@happier-dev/protocol';
import type { WorkspaceRootOwnershipHandle } from './workspaceSyncRootOwnership';
import type { MachineWorkspaceRefV1, ManagedWorkspaceRefV2, WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import type { HandoffWorkspaceActionV1, WorkspaceSyncPhysicalEndpointV1 } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import type { RpcHandlerContext } from '@/api/rpc/types';
import type { WorkspaceSyncStatusWatchRequestV1, WorkspaceSyncStatusWatchResultV1 } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';

export type {
  ReadWorkspaceSyncFileResultV1,
  ReadWorkspaceSyncFileV1,
  WorkspaceContentPolicyV1,
  WorkspaceSyncConflictListV1,
  WorkspaceSyncConflictPageRequestV1,
  WorkspaceSyncConflictPageV1,
  WorkspaceSyncConflictV1,
  WorkspaceSyncConflictInspectRpcRequestV1,
  WorkspaceSyncConflictInspectRpcResultV1,
  WorkspaceSyncCopyOnceV1,
  WorkspaceSyncModeV1,
  WorkspaceSyncPersistentModeV1,
  WorkspaceSyncRelationshipV1,
  WorkspaceSyncRelationshipsListRpcRequestV1,
  WorkspaceSyncRelationshipsListRpcResultV1,
  WorkspaceSyncStatusV1,
} from '@happier-dev/protocol';

/** The two native Handoff choices that preserve destination-only files. */
export function readInstalledHandoffReplacementChoice(action?: HandoffWorkspaceActionV1): 'copy_once' | 'keep_synced' | undefined {
  if (action?.kind === 'copy_once') return 'copy_once';
  if (action?.kind === 'create_relationship' && action.mode === 'keep_synced') return 'keep_synced';
  return undefined;
}

export function computeWorkspaceSyncPolicyDigest(policy: Omit<WorkspaceContentPolicyV1, 'policyDigest'>): string {
  return computeCanonicalWorkspaceSyncPolicyDigest(policy);
}

/** One value per target preparation: its prepare carries it and every request for the copy's files brings it back. */
export function createWorkspaceSyncSeedRequestKey(): string {
  return randomBytes(32).toString('hex');
}

type ManagedSourceSeedReader = Pick<import('@/workspaces/activation/privateProjectSyncEffect').PrivateProjectNativeSync,
  'prepareSourceSeedExport' | 'readSourceSeedBlob'>
  & Partial<Pick<import('@/workspaces/activation/privateProjectSyncEffect').PrivateProjectNativeSync, 'releaseSourceSeedExport'>>;
export type WorkspaceSyncSourceSeedEndpoints = Readonly<{
  acceptedSource?: MachineWorkspaceRefV1;
  acceptedTarget?: WorkspaceRefV1;
  onCopyStarted?: () => void;
  managedSource?: Readonly<{ workspace: ManagedWorkspaceRefV2; ownership: WorkspaceRootOwnershipHandle; reader?: ManagedSourceSeedReader }>;
}>;

export type WorkspaceSyncRelationshipPreparation = Readonly<{
  transient: true;
  targetBootstrap: 'use_existing' | 'materialize_from_source_workspace';
  replaceRelationshipId?: string;
  targetReplacementApproval?: HandoffTargetReplacementApprovalV1;
  targetReplacementApprovalReceiptId?: string;
  targetReplacementApprovalActionInput?: unknown;
  /** The admitted context carried to target preparation and cleanup. */
  requesterTarget?: WorkspaceSyncRequesterTarget;
}>;

/**
 * The admitted path for one relationship bootstrap: a local Handoff or a signed
 * requester path. Held in-process for the creation transaction.
 */
export type WorkspaceSyncRequesterTarget = Readonly<{
  /** The admitted ingress context the prepare carries. */
  context: RpcHandlerContext;
  admittedTarget?: Readonly<{ machineId: string; rootPath: string; targetManaged?: Pick<ManagedWorkspaceRefV2, 'managedId' | 'controller'> }>;
  /** Home-proven TARGET installation; both releases address it. */
  physicalEndpoint?: WorkspaceSyncPhysicalEndpointV1;
  /** The installed SOURCE writer's release context for that endpoint. */
  cleanupContext: RpcHandlerContext;
}>;

/** Exact requester-admitted finite effect, including its physical endpoint selection. */
export type WorkspaceSyncFlushExpectation = Readonly<{
  relationship: WorkspaceSyncRelationshipV1;
  workspaceRefs: readonly WorkspaceRefV1[];
}>;

/** A read-only participant in a root already fenced by a linked workspace. */
export type WorkspaceSyncSourceRootLoan = Readonly<{
  handle: WorkspaceRootOwnershipHandle;
  release(): Promise<void>;
}>;

/** Whose copy reads the folder. It is lent out of a link of the same person. */
export type WorkspaceSyncCopySourceRequester = Readonly<{ accountId: string; rootPath: string }>;

/** Daemon-local lifecycle interface; wire shapes remain protocol-owned. */
export interface ManagedWorkspaceSync {
  /** Concrete lifecycle owners provide this; a missing applicable producer remains unknown. */
  readonly activity?: import('@/daemon/lifecycle/managedActivity').LiveWorkProducerV1;
  /** Daemon-local retained root authority for a reviewed entry effect. */
  resolveLocalResolutionEndpoint(relationshipId: string, workspaceRefId: string): Promise<Readonly<{
    /** Exact retained controller definition when proving initial recovery custody. */
    relationship?: WorkspaceSyncRelationshipV1;
    canonicalRoot: string;
    assertCurrentAuthority(): Promise<void>;
  }> | null>;
  /** True from the moment a link's engine may write until the controller has stopped it and given its folders back. */
  holdsLinkRoots(relationshipId: string): boolean;
  borrowSourceRootForCopy(operationId: string, workspaceRefId: string,
    requester?: WorkspaceSyncCopySourceRequester): Promise<WorkspaceSyncSourceRootLoan | null>;
  get(relationshipId: string, signal?: AbortSignal): Promise<WorkspaceSyncStatusV1 | null>;
  list(signal?: AbortSignal, relationshipIds?: ReadonlySet<string>): Promise<readonly WorkspaceSyncStatusV1[]>;
  watchStatuses(request: WorkspaceSyncStatusWatchRequestV1, signal?: AbortSignal, admittedRelationshipIds?: ReadonlySet<string>): Promise<WorkspaceSyncStatusWatchResultV1>;
  subscribe(relationshipId: string, signal: AbortSignal): AsyncIterable<WorkspaceSyncStatusV1>;
  ensure(definition: WorkspaceSyncRelationshipV1, signal?: AbortSignal, preparation?: WorkspaceSyncRelationshipPreparation): Promise<WorkspaceSyncStatusV1>;
  copyOnce(input: WorkspaceSyncCopyOnceV1, signal?: AbortSignal, ownershipHandles?: readonly WorkspaceRootOwnershipHandle[]): Promise<WorkspaceSyncStatusV1>;
  flush(relationshipId: string, signal?: AbortSignal, expected?: WorkspaceSyncFlushExpectation): Promise<WorkspaceSyncStatusV1>;
  pause(relationshipId: string, signal?: AbortSignal): Promise<WorkspaceSyncStatusV1>;
  resume(relationshipId: string, signal?: AbortSignal): Promise<WorkspaceSyncStatusV1>;
  terminate(relationshipId: string, signal?: AbortSignal): Promise<void>;
  listConflicts(request: WorkspaceSyncConflictPageRequestV1, signal?: AbortSignal): Promise<WorkspaceSyncConflictPageV1>;
  listRelationships(request: WorkspaceSyncRelationshipsListRpcRequestV1, signal?: AbortSignal, admittedRelationshipIds?: ReadonlySet<string>, admittedDefinitions?: readonly WorkspaceSyncRelationshipV1[] | null): Promise<WorkspaceSyncRelationshipsListRpcResultV1>;
  inspectConflict(request: WorkspaceSyncConflictInspectRpcRequestV1, signal?: AbortSignal, admittedRelationshipIds?: ReadonlySet<string>,
    context?: RpcHandlerContext): Promise<WorkspaceSyncConflictInspectRpcResultV1>;
  resolveConflict(
    request: WorkspaceSyncConflictResolutionV1,
    signal: AbortSignal | undefined,
    actionReceiptId: string,
    context?: RpcHandlerContext,
  ): Promise<WorkspaceSyncConflictResolutionResultV1>;
  readFile(request: ReadWorkspaceSyncFileV1, signal?: AbortSignal): Promise<ReadWorkspaceSyncFileResultV1>;
  withAuthorizedSourceSeedExport<T>(
    request: Readonly<{
      operationId: string;
      sourceWorkspaceRefId: string;
      targetMachineId: string;
      seedRequestKey: string;
      contentPolicy: WorkspaceContentPolicyV1;
    }>,
    exportSource: (canonicalSourcePath: string, managedSource?: WorkspaceSyncSourceSeedEndpoints['managedSource']) => Promise<T>,
  ): Promise<T>;
  /** The admitted source's bytes start to move for this operation. */
  notifySourceSeedCopyStarted(operationId: string): void;
  withSourceSeedAuthorization<T>(
    operation: WorkspaceSyncRelationshipV1 | WorkspaceSyncCopyOnceV1,
    ownershipHandles: readonly WorkspaceRootOwnershipHandle[],
    /** Receives the value its prepare carries to the receiving computer. */
    action: (seedRequestKey: string) => Promise<T>,
    endpoints?: WorkspaceSyncSourceSeedEndpoints,
  ): Promise<T>;
}
