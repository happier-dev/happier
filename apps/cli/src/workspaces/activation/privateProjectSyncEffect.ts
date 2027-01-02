import { dirname, join } from 'node:path';
import { realpath } from 'node:fs/promises';
import type { TransferEndpointCandidate, WorkspaceContentPolicyV1 } from '@happier-dev/protocol';
import { logger } from '@/ui/logger';
import type { ActiveProjectAccountRowsSnapshot } from '@/workspaces/projectAccountRows';
import { createWorkspaceSyncTargetAuthority, isWorkspaceSyncLocalNamespace, type WorkspaceSyncLocalManagedTarget, type WorkspaceSyncTargetAuthority, type WorkspaceSyncTargetAuthorityDependencies, type WorkspaceSyncConflictRecoveryContext } from '@/workspaces/sync/workspaceSyncTargetAuthority';
import type { DirectTransferPayloadEnvelope } from '@/workspaces/sync/directTransferSeedClient';
import { createWorkspaceRootOwnershipManager, type WorkspaceRootOwnershipHandle, type WorkspaceRootOwnershipRequest, type WorkspaceRootOwnershipResult } from '@/workspaces/sync/workspaceSyncRootOwnership';
import type { PublicReleaseRingId } from '@happier-dev/release-runtime/releaseRings';
import { resolveWorkspaceSyncNativeRuntime } from '@/workspaces/sync/workspaceSyncNativeRuntime';
import { measureSessionLaunchPhase } from '@/session/creation/sessionLaunchTiming';
import type { MaterializedProjectCheckout } from './materializeProjectCheckout';
import type { createWorkspaceEffectScmRegistry, WorkspaceCheckoutEffect, WorkspaceCheckoutEffectContext, WorkspaceEffectScmRegistrations } from './workspaceEffect';
import { isPrivateProjectCheckoutRoot, privateProjectCheckoutRefusal } from './privateProjectCheckout';
import type { WorkspaceSyncSourceRootLoan } from '@/workspaces/sync/workspaceSyncTypes';
import type { WorkspaceSyncNativeCopyOwner } from '@/workspaces/sync/workspaceSyncFinalReadyFact';
import type { ScmWorkspaceIntegrationWorkspaceTransferMetadata } from '@/scm/workspace/workspaceTransfer';

import type { createWorkspaceSyncSeedExport, materializeWorkspaceSyncSeedExport } from '@/workspaces/sync/workspaceSyncSeedTransfer';
import type { inspectWorkspaceLocationWithScmWorkspace } from '@/scm/workspace/workspaceLocationInspection';

export type PrivateProjectNativeSync = Pick<WorkspaceSyncTargetAuthority,
  'preflightHandoffTargetReplacementHere' | 'prepareBootstrapHere' | 'prepareBootstrapAtTarget' | 'getPreparedBootstrapOwnership' | 'releaseBootstrapHere' | 'borrowSourceRootForCopy'
  | 'authorizeWorkspaceSyncMachineAgent' | 'acquireWorkspaceSyncMachineIngress' | 'openLocalWorkspaceAgentIngress' | 'reconcileRetainedBootstraps' | 'releaseAllRetainedBootstraps'
  | 'readFileHere' | 'observeEntryHere' | 'stageConflictResolutionHere' | 'applyStagedConflictResolutionHere' | 'discardStagedConflictResolutionHere' | 'releaseConflictResolutionCaptureHere'> & Readonly<{
  recoverConflictResolutionHere(request: Parameters<WorkspaceSyncTargetAuthority['recoverConflictResolutionHere']>[0], signal?: AbortSignal,
    context?: Omit<WorkspaceSyncConflictRecoveryContext, 'getProjectSnapshot'>): ReturnType<WorkspaceSyncTargetAuthority['recoverConflictResolutionHere']>;
  replaceSnapshot(snapshot: ActiveProjectAccountRowsSnapshot | null): Promise<void>;
  inspectCheckout(subdir?: string): Promise<MaterializedProjectCheckout>;
  resolveLocalRoot(rootPath: string): Promise<string>;
  acquireLocalRoot(request: WorkspaceRootOwnershipRequest): Promise<WorkspaceRootOwnershipResult>;
  /** SOURCE seed of this member's own folder, built as the member; returns the seed envelope. */
  prepareSourceSeedExport(request: Readonly<{ operationId: string; sourcePath: string; contentPolicy: WorkspaceContentPolicyV1; exclusionCandidates?: readonly string[] }>): Promise<Uint8Array>;
  /** Finite Session return bytes materialized only into this admitted checkout. */
  materializeCapturedSeed(request: Readonly<{
    operationId: string;
    resolvePayloadSource(input: Readonly<{ transferId: string }>): Promise<Readonly<{
      sizeBytes: number;
      manifestHash: string;
      readChunk(input: Readonly<{ offset: number; length: number }>): Promise<Uint8Array>;
      dispose(): Promise<void>;
    }>>;
  }>): Promise<Readonly<{ dispose(): Promise<void> }>>;
  /** Canonical reviewed capture envelope and blob descriptors, read in this endpoint's filesystem. */
  prepareSourceConflictResolutionExport(request: Parameters<WorkspaceSyncTargetAuthority['prepareConflictResolutionExport']>[0]): Promise<Readonly<{
    payload: Uint8Array;
    blobs: Awaited<ReturnType<WorkspaceSyncTargetAuthority['prepareConflictResolutionExport']>>['blobs'];
  }>>;
  /** One chunk of a blob named by that seed, read as the member. */
  readSourceSeedBlob(request: Readonly<{ operationId: string; transferId: string; offset: number; length: number }>): Promise<Uint8Array>;
  /** Release a prepared source seed or conflict-resolution export once transfer custody ends. */
  releaseSourceSeedExport(request: Readonly<{ operationId: string }>): Promise<void>;
  dispose(): Promise<void>;
  agentExecutablePath: string;
  /** Settles when that process is gone, also when its connection broke. Nothing it held is held any more. */
  ended: Promise<void>;
}>;

/** Same-binary transport uses the existing bridge's disposable result scope. */
type DisposableRootHandle = WorkspaceRootOwnershipHandle & Readonly<{ dispose(): Promise<void> }>;
export type PrivateProjectNativeSyncProcessPort = Omit<PrivateProjectNativeSync, 'ended' | 'acquireWorkspaceSyncMachineIngress' | 'openLocalWorkspaceAgentIngress' | 'acquireLocalRoot' | 'prepareBootstrapAtTarget' | 'getPreparedBootstrapOwnership' | 'borrowSourceRootForCopy'> & Readonly<{
  getPreparedBootstrapOwnership(request: Parameters<WorkspaceSyncTargetAuthority['getPreparedBootstrapOwnership']>[0]): Promise<DisposableRootHandle>;
  borrowSourceRootForCopy(request: Parameters<WorkspaceSyncTargetAuthority['borrowSourceRootForCopy']>[0]): Promise<(WorkspaceSyncSourceRootLoan & { dispose(): Promise<void> }) | null>;
  acquireWorkspaceSyncMachineIngress(request: Parameters<WorkspaceSyncTargetAuthority['acquireWorkspaceSyncMachineIngress']>[0]):
    Promise<Awaited<ReturnType<WorkspaceSyncTargetAuthority['acquireWorkspaceSyncMachineIngress']>> & Readonly<{ dispose(): Promise<void> }>>;
  openLocalWorkspaceAgentIngress(request: Parameters<WorkspaceSyncTargetAuthority['openLocalWorkspaceAgentIngress']>[0]):
    Promise<Awaited<ReturnType<WorkspaceSyncTargetAuthority['openLocalWorkspaceAgentIngress']>> & Readonly<{ dispose(): Promise<void> }>>;
  acquireLocalRoot(request: WorkspaceRootOwnershipRequest): Promise<DisposableRootHandle | Extract<WorkspaceRootOwnershipResult, { kind: 'overlap' }>>;
  prepareBootstrapAtTarget(request: Parameters<WorkspaceSyncTargetAuthority['prepareBootstrapAtTarget']>[0], context?: Parameters<WorkspaceSyncTargetAuthority['prepareBootstrapAtTarget']>[1]):
    Promise<Omit<Awaited<ReturnType<WorkspaceSyncTargetAuthority['prepareBootstrapAtTarget']>>, 'ownershipHandles'> & { ownershipHandles?: readonly DisposableRootHandle[] }>;
}>;

export type PrivateProjectSyncEffectConfiguration = Readonly<{
  serverId: string;
  machineId: string;
  accountId: string;
  localManagedTarget?: WorkspaceSyncLocalManagedTarget;
  snapshot: ActiveProjectAccountRowsSnapshot;
  /** Already verified by the incumbent managed Mutagen runtime owner. */
  agent: Readonly<{ executablePath: string }> | Readonly<{ releaseChannel: PublicReleaseRingId }>;
}>;

export type PrivateProjectSyncNetwork = Pick<WorkspaceSyncTargetAuthorityDependencies,
  'refreshProjectSnapshot' | 'readChildMachineFacts' | 'readExpectedMachineEndpoint' | 'callWorkspaceTargetPhase' | 'callMachineRpc' | 'assertConflictResolutionAuthorized' | 'requestResolutionExport' | 'assertTargetReplacementAuthorized'> & Readonly<{
  /** Location facts come from the controller's SCM owner over the admitted target transport. */
  inspectNativeWorkspaceLocation?(input: Readonly<{ signal?: AbortSignal }>): ReturnType<typeof inspectWorkspaceLocationWithScmWorkspace>;
  /** The admitted controller owns SCM integration over its exact target transport. */
  reconcileNativeWorkspaceIntegration?(input: Readonly<{ workspaceIntegrationMetadata?: ScmWorkspaceIntegrationWorkspaceTransferMetadata;
    signal?: AbortSignal }>): Promise<void>;
  /** The native worker consumes the existing transfer source; host paths never cross into its filesystem. */
  requestNativeResolutionExport?(request: Parameters<NonNullable<WorkspaceSyncTargetAuthorityDependencies['requestResolutionExport']>>[0]): Promise<Readonly<{
    resolvePayloadSource(input: Readonly<{ transferId: string }>): Promise<Readonly<{
      sizeBytes: number;
      manifestHash: string;
      readChunk(input: Readonly<{ offset: number; length: number }>): Promise<Uint8Array>;
    }>>;
    release(): Promise<void>;
  }>>;
  /** Parent owns requester/transport authority; the member owns every file write. */
  prepareSourceSeed(input: Readonly<{ operationId: string; sourceMachineId: string;
    sourceWorkspaceRefId: string; seedRequestKey: string; contentPolicy: WorkspaceContentPolicyV1; exclusionCandidates?: readonly string[]; signal?: AbortSignal }>): Promise<Readonly<{
    transferId: string;
    sizeBytes: number;
    manifestHash: string;
    /** Callback-backed finite bytes; a guest never receives a carrier-local TCP endpoint. */
    resolvePayloadSource?(input: Readonly<{ transferId: string }>): Promise<Readonly<{
      sizeBytes: number;
      manifestHash: string;
      readChunk(input: Readonly<{ offset: number; length: number }>): Promise<Uint8Array>;
    }>>;
    /** A file whose connection broke is asked for again with the port that failed. */
    openPayload(input: Readonly<{ transferId: string; failedPort?: number; signal?: AbortSignal }>): Promise<Readonly<{
      endpointCandidates: readonly TransferEndpointCandidate[];
      envelope: DirectTransferPayloadEnvelope;
      replaceablePort?: number;
      dispose(): Promise<void>;
    }>>;
    dispose(): Promise<void>;
  }>>;
}>;

export type DaemonProjectCopyFiles = Readonly<{
  stateDirectory: string;
  rootOwnershipManager: ReturnType<typeof createWorkspaceRootOwnershipManager>;
}>;

export type WorkspaceNativeSyncEffect = Readonly<{
  kind: 'native_sync';
  checkout: WorkspaceCheckoutEffect;
  /** Captured native home, never inferred from an Account or request path. */
  memberHome: string;
}>;

/** Finite recovery of the original copied base in the retained guest namespace. */
export type WorkspaceNativeCopyBaselineEffect = Readonly<{
  kind: 'native_copy_baseline';
  workspaceRoot: string;
  memberHome: string;
  owner: WorkspaceSyncNativeCopyOwner;
  policyDigest: WorkspaceContentPolicyV1['policyDigest'];
}>;

/** The target authority and SCM run together in the admitted placement. */
export async function executePrivateProjectSyncEffect(effect: WorkspaceNativeSyncEffect
  | Readonly<{ checkout: WorkspaceCheckoutEffect; daemonFiles: DaemonProjectCopyFiles; activeRegistry: WorkspaceEffectScmRegistrations }>,
  configuration: PrivateProjectSyncEffectConfiguration, network: PrivateProjectSyncNetwork,
  context: WorkspaceCheckoutEffectContext): Promise<PrivateProjectNativeSyncProcessPort> {
  const checkout = effect.checkout;
  const daemonFiles = 'daemonFiles' in effect ? effect.daemonFiles : undefined;
  const memberHome = 'memberHome' in effect ? effect.memberHome : undefined;
  const action = checkout.request.materialization.kind === 'sync' ? checkout.request.materialization.workspaceAction : undefined;
  const guestTiming = configuration.localManagedTarget && {
    managedId: configuration.localManagedTarget.managedId,
    operationId: action?.kind === 'relationship' ? action.relationshipId : undefined,
  };
  const agentExecutablePath = 'executablePath' in configuration.agent ? configuration.agent.executablePath
    : (await resolveWorkspaceSyncNativeRuntime({ ...configuration.agent,
      ...(guestTiming ? { managedGuestHome: memberHome, guestTiming } : {}),
    })).agentPath;
  const managedTarget = configuration.localManagedTarget && configuration.snapshot.workspaceRefs.find(ref => ref.id === checkout.workspaceRefId
    && isWorkspaceSyncLocalNamespace(ref, configuration.serverId, configuration.machineId, configuration.localManagedTarget));
  const materialization = checkout.request.materialization;
  if (materialization.kind !== 'sync') throw privateProjectCheckoutRefusal();
  const targetRoot = materialization.targetPath;
  const validTarget = configuration.localManagedTarget
    ? managedTarget?.rootPath === targetRoot && dirname(targetRoot) === checkout.workspaceRoot && checkout.existingRootPath === targetRoot
    : isPrivateProjectCheckoutRoot(checkout.workspaceRoot, targetRoot);
  if (!validTarget) {
    throw privateProjectCheckoutRefusal();
  }
  let snapshot: ActiveProjectAccountRowsSnapshot | null = configuration.snapshot;
  const sourceDescriptor = checkout.request.source;
  const source = sourceDescriptor.kind === 'workspace'
    ? snapshot.workspaceRefs.find(ref => ref.id === sourceDescriptor.workspaceId && ref.serverId === configuration.serverId) : undefined;
  const isLocalWorkspace = (ref: import('@happier-dev/protocol').WorkspaceRefV1) => isWorkspaceSyncLocalNamespace(ref, configuration.serverId, configuration.machineId, configuration.localManagedTarget);
  const localSource = source && isLocalWorkspace(source) ? source : undefined;
  if (localSource && daemonFiles) throw privateProjectCheckoutRefusal();
  if (localSource && !configuration.localManagedTarget && !isPrivateProjectCheckoutRoot(checkout.workspaceRoot, localSource.rootPath)) throw privateProjectCheckoutRefusal();
  const localRoots = new Map<string, { rootPath: string; ownership?: WorkspaceRootOwnershipHandle }>([
    [checkout.workspaceRefId, { rootPath: targetRoot }], ...(localSource ? [[localSource.id, { rootPath: localSource.rootPath }] as const] : []),
  ]);
  const assertLocalRoot = (rootPath: string, workspaceRefId?: string) => {
    if (workspaceRefId ? localRoots.get(workspaceRefId)?.rootPath !== rootPath : ![...localRoots.values()].some(entry => entry.rootPath === rootPath)) throw privateProjectCheckoutRefusal();
  };
  const stateDirectory = daemonFiles?.stateDirectory ?? join(memberHome!, '.happier', 'workspace-sync');
  const rootOwnershipManager = daemonFiles?.rootOwnershipManager
    ?? createWorkspaceRootOwnershipManager({ lockDirectory: join(memberHome!, '.happier', 'runtime', 'workspace-sync-root-ownership') });
  const assertBoundId = (workspaceRefId: string) => {
    if (workspaceRefId !== checkout.workspaceRefId) throw privateProjectCheckoutRefusal();
  };
  const replaceSnapshot = (next: ActiveProjectAccountRowsSnapshot | null) => {
    const target = next?.workspaceRefs.find(ref => ref.id === checkout.workspaceRefId && ref.serverId === configuration.serverId);
    if (target && (target.rootPath !== targetRoot || !isLocalWorkspace(target))) throw privateProjectCheckoutRefusal();
    const nextSource = localSource && next?.workspaceRefs.find(ref => ref.id === localSource.id && ref.serverId === configuration.serverId);
    if (nextSource && (nextSource.rootPath !== localSource?.rootPath || !isLocalWorkspace(nextSource))) throw privateProjectCheckoutRefusal();
    snapshot = next;
  };
  replaceSnapshot(snapshot);
  const createRegistry = async () => {
    const { createWorkspaceEffectScmRegistry } = await import('./workspaceEffect');
    return createWorkspaceEffectScmRegistry(checkout, { ...context,
      ...('daemonFiles' in effect ? { activeRegistry: effect.activeRegistry }
        : { managedGuestHome: configuration.localManagedTarget ? memberHome : undefined }) });
  };
  let registryPromise: ReturnType<typeof createWorkspaceEffectScmRegistry> | undefined;
  const readScmRegistry = async () => {
    context.signal.throwIfAborted();
    registryPromise ??= guestTiming ? measureSessionLaunchPhase('guest_scm_registry', guestTiming, createRegistry) : createRegistry();
    return (await registryPromise).registry;
  };
  const nativeResolutionExport = network.requestNativeResolutionExport;
  const requestResolutionExport: WorkspaceSyncTargetAuthorityDependencies['requestResolutionExport'] = nativeResolutionExport
    ? async request => {
      const remote = await nativeResolutionExport(request);
      return {
        requestPayload: async ({ transferId, destinationPath }) => {
          const source = await remote.resolvePayloadSource({ transferId });
          const { writeTransferPayloadSourceToFile } = await import('@/machines/transfer/transferPayloadFileSink');
          await writeTransferPayloadSourceToFile({ source: { kind: 'native', sizeBytes: source.sizeBytes,
            manifestHash: source.manifestHash, readChunk: async input => Buffer.from(await source.readChunk(input)) }, destinationPath });
        },
        release: remote.release,
      };
    } : configuration.localManagedTarget ? undefined : network.requestResolutionExport;
  const authority = createWorkspaceSyncTargetAuthority({
    localServerId: configuration.serverId, localMachineId: configuration.machineId, localAccountId: configuration.accountId,
    localWorkspaceRefId: checkout.workspaceRefId,
    readScmRegistry,
    ...(configuration.localManagedTarget ? { localManagedTarget: configuration.localManagedTarget } : {}),
    ...(network.assertConflictResolutionAuthorized ? { assertConflictResolutionAuthorized: network.assertConflictResolutionAuthorized } : {}),
    ...(requestResolutionExport ? { requestResolutionExport } : {}),
    ...(network.assertTargetReplacementAuthorized ? { assertTargetReplacementAuthorized: network.assertTargetReplacementAuthorized } : {}),
    getProjectSnapshot: () => snapshot,
    ...(network.refreshProjectSnapshot ? { refreshProjectSnapshot: async (signal, ingress) => {
      const next = await network.refreshProjectSnapshot!(signal, ingress);
      replaceSnapshot(next);
      return next;
    } } : {}),
    ...(network.readChildMachineFacts ? { readChildMachineFacts: network.readChildMachineFacts } : {}),
    ...(network.readExpectedMachineEndpoint ? { readExpectedMachineEndpoint: network.readExpectedMachineEndpoint } : {}),
    ...(network.callWorkspaceTargetPhase ? { callWorkspaceTargetPhase: network.callWorkspaceTargetPhase } : {}),
    callMachineRpc: network.callMachineRpc,
    resolutionMaterialDirectory: join(stateDirectory, 'resolution'),
    resolveLocalResolutionEndpoint: async (relationshipId, workspaceRefId) => {
      const root = localRoots.get(workspaceRefId);
      const handle = root?.ownership;
      const relationship = snapshot?.relationships.find(row => row.relationshipId === relationshipId);
      if (!root || !relationship) return null;
      if (!handle) {
        // A guest keeps a target for the links that end in it. It runs on its controller, so as alpha it is the link's
        // source (resolveWorkspaceSyncRelationshipEndpointRoles), and the folder itself answers.
        if (!configuration.localManagedTarget || relationship.alphaWorkspaceRefId !== workspaceRefId) return null;
        return { relationship, canonicalRoot: root.rootPath, assertCurrentAuthority: async () => {
          if (await realpath(root.rootPath).catch(() => null) !== root.rootPath) {
            throw Object.assign(new Error('Workspace root ownership is unavailable'), { code: 'workspace_root_ownership_lost' });
          }
        } };
      }
      return { relationship, canonicalRoot: handle.owner.canonicalRoot, assertCurrentAuthority: async () => {
        if (root.ownership !== handle || handle.owner.rootFingerprint === null) {
          throw Object.assign(new Error('Workspace root ownership is unavailable'), { code: 'workspace_root_ownership_lost' });
        }
        await handle.assertCurrentRootIdentity(handle.owner.rootFingerprint);
      } };
    },
    bootstrap: {
      materializationDirectory: join(stateDirectory, 'materialization'), rootOwnershipManager,
      ...(daemonFiles ? { requireNewTarget: true as const } : {}),
      prepareGitTarget: async input => {
        if (input.sourceRootPath) assertLocalRoot(input.sourceRootPath);
        const { prepareWorkspaceSyncGitTarget } = await import('@/workspaces/sync/workspaceSyncTargetBootstrap');
        return prepareWorkspaceSyncGitTarget(input, {
          inspectWorkspaceLocation: async input => {
            if (!configuration.localManagedTarget) {
              const { inspectWorkspaceLocationWithScmWorkspace } = await import('@/scm/workspace/workspaceLocationInspection');
              return inspectWorkspaceLocationWithScmWorkspace({ ...input, registry: await readScmRegistry() });
            }
            if (!network.inspectNativeWorkspaceLocation) throw Object.assign(new Error('Native SCM target transport is unavailable'), { code: 'workspace_sync_unavailable' });
            return network.inspectNativeWorkspaceLocation({ signal: context.signal });
          },
          realizeWorkspaceCheckout: async input => {
            const { realizeWorkspaceCheckoutWithScmWorkspace } = await import('@/scm/workspace/workspaceCheckoutOperations');
            return realizeWorkspaceCheckoutWithScmWorkspace({ ...input, registry: await readScmRegistry() });
          },
        });
      },
      // A finished copy settles through the same admitted SCM registrations.
      rehydrateMaterializationFromReceiptPath: async input => {
        const { rehydrateWorkspaceTargetMaterializationFromReceiptPath } = await import('@/scm/workspace/workspaceExportMaterialization');
        return rehydrateWorkspaceTargetMaterializationFromReceiptPath({ ...input, registry: readScmRegistry });
      },
      materializeLocalSeed: async input => {
        assertLocalRoot(input.sourcePath);
        // Same-machine source must be readable by the already selected member;
        // it never borrows daemon traversal or a different OS identity.
        const { materializeLocalWorkspaceSyncSeed, resolveWorkspaceSyncSeedTransfer } = await import('@/workspaces/sync/workspaceSyncSeedTransfer');
        return materializeLocalWorkspaceSyncSeed({ ...input, activeServerDir: stateDirectory,
          targetPath: input.canonicalRoot, workspaceTransfer: resolveWorkspaceSyncSeedTransfer(input.contentPolicy, input.exclusionCandidates), registry: await readScmRegistry() });
      },
      materializeRemoteSeed: async input => {
        let prepared: Awaited<ReturnType<PrivateProjectSyncNetwork['prepareSourceSeed']>> | undefined;
        try {
          const { materializeWorkspaceSyncSeedExport } = await import('@/workspaces/sync/workspaceSyncSeedTransfer');
          return await materializeWorkspaceSyncSeedExport({ operationId: input.operationId, targetPath: input.canonicalRoot,
            materializationReceiptPath: input.materializationReceiptPath, originalTargetExists: input.originalTargetExists,
            targetFence: input.targetFence, signal: input.signal,
            requestPayload: async request => {
              // The envelope is requested once before any blob. Its signal also
              // stops controller-side reads and carrier staging for this seed.
              const seed = prepared ??= await network.prepareSourceSeed({ operationId: input.operationId, sourceMachineId: input.sourceMachineId,
                sourceWorkspaceRefId: input.sourceWorkspaceRefId, seedRequestKey: input.seedRequestKey, contentPolicy: input.contentPolicy,
                ...(input.exclusionCandidates ? { exclusionCandidates: input.exclusionCandidates } : {}), signal: request.signal });
              const payloadRequest = request.transferId === input.operationId
                ? { ...request, expectedSizeBytes: seed.sizeBytes, expectedManifestHash: seed.manifestHash }
                : request;
              if (seed.resolvePayloadSource) {
                const source = await seed.resolvePayloadSource({ transferId: request.transferId });
                const { writeTransferPayloadSourceToFile } = await import('@/machines/transfer/transferPayloadFileSink');
                return await writeTransferPayloadSourceToFile({ ...payloadRequest,
                  source: { kind: 'native', sizeBytes: source.sizeBytes, manifestHash: source.manifestHash,
                    readChunk: async chunk => Buffer.from(await source.readChunk(chunk)) },
                });
              }
              if (configuration.localManagedTarget) {
                throw Object.assign(new Error('Native workspace seed byte source is unavailable'), { code: 'target_bootstrap_offline' });
              }
              const { fetchDirectTransferCopyFile } = await import('@/workspaces/sync/directTransferSeedClient');
              return await fetchDirectTransferCopyFile(seed.openPayload, request, async payload => {
                if (!payload.envelope) {
                  throw Object.assign(new Error('Native workspace seed byte source is unavailable'), { code: 'target_bootstrap_offline' });
                }
                const { requestDirectPeerTransferToFile } = await import('@/machines/transfer/directPeerTransport');
                return await requestDirectPeerTransferToFile({ ...payloadRequest, envelope: payload.envelope,
                  endpointCandidates: payload.endpointCandidates });
              });
            },
            materializeWorkspaceExportArtifacts: async request => {
              const { materializeWorkspaceExportArtifactsWithScmWorkspace } = await import('@/scm/workspace/workspaceExportMaterialization');
              return materializeWorkspaceExportArtifactsWithScmWorkspace({ ...request, registry: await readScmRegistry(),
                ...(configuration.localManagedTarget && network.reconcileNativeWorkspaceIntegration ? {
                  reconcilePostMaterialization: async ({ workspaceIntegrationMetadata }) =>
                    network.reconcileNativeWorkspaceIntegration!({ workspaceIntegrationMetadata, signal: input.signal }),
                } : {}),
              });
            },
          });
        } finally {
          await prepared?.dispose().catch(() => logger.warnLocalFile('[Workspace Sync] Seed export cleanup failed'));
        }
      },
    },
    openRootedAgent: async input => {
      context.signal.throwIfAborted();
      const { launchWorkspaceSyncLocalAgent } = await import('@/daemon/startup/workspaceSyncNativeProcessLaunchers');
      return launchWorkspaceSyncLocalAgent({ executablePath: agentExecutablePath,
        args: ['synchronizer', '--external', '--root', input.canonicalRoot], dataDirectory: join(stateDirectory, 'mutagen'), signal: input.signal });
    },
  });
  // All exported callbacks run behind the same private bridge. Preserve Error
  // codes once at that boundary; no duplicate target admission is introduced.
  const call = async <T>(operation: () => Promise<T>): Promise<T> => {
    try {
      return await operation();
    } catch (error) {
      const { privateSyncEffectError } = await import('./privateSyncEffectError');
      throw privateSyncEffectError(error);
    }
  };
  let disposal: Promise<void> | undefined;
  let capturedSeed: Awaited<ReturnType<typeof materializeWorkspaceSyncSeedExport>> | undefined;
  // The daemon serves these seeds but never opens a path in this member folder (MEMBER-CHILD-READS-1115).
  const sourceSeeds = new Map<string, Readonly<{ scope: Awaited<ReturnType<typeof createWorkspaceSyncSeedExport>>['onDemandScope']; actionReceiptId?: string; dispose?: () => Promise<void> | void }>>();
  const disposableHandle = (handle: WorkspaceRootOwnershipHandle): DisposableRootHandle => ({ ...handle, dispose: handle.release });
  return {
    agentExecutablePath,
    borrowSourceRootForCopy: request => call(async () => {
      if (request.workspaceRefId !== checkout.workspaceRefId && request.workspaceRefId !== source?.id) throw privateProjectCheckoutRefusal();
      const loan = await authority.borrowSourceRootForCopy(request);
      return loan && { ...loan, dispose: loan.release };
    }),
    preflightHandoffTargetReplacementHere: (request, signal, ingress) => call(async () => {
      if (request.targetPath !== targetRoot) throw privateProjectCheckoutRefusal();
      return authority.preflightHandoffTargetReplacementHere(request, signal, ingress);
    }),
    getPreparedBootstrapOwnership: request => call(async () => {
      assertBoundId(request.targetWorkspaceRefId);
      return disposableHandle(await authority.getPreparedBootstrapOwnership(request));
    }),
    prepareBootstrapHere: (request, signal, ingress, admitted) => call(async () => {
      assertBoundId(request.targetWorkspaceRefId); context.onEffectsIssued();
      return authority.prepareBootstrapHere(request, signal, ingress, admitted);
    }),
    prepareBootstrapAtTarget: (request, ingress) => call(async () => {
      assertBoundId(request.targetWorkspaceRefId); context.onEffectsIssued();
      const { ownershipHandles, ...reply } = await authority.prepareBootstrapAtTarget(request, ingress);
      return { ...reply, ...(ownershipHandles ? { ownershipHandles: ownershipHandles.map(disposableHandle) } : {}) };
    }),
    resolveLocalRoot: rootPath => call(async () => {
      assertLocalRoot(rootPath);
      // A target not yet materialized resolves to its admitted path, as the
      // installed controller's own resolution does; bootstrap creates it.
      const canonicalRoot = await realpath(rootPath).catch((error: unknown) => {
        if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return rootPath;
        throw error;
      });
      if (canonicalRoot !== rootPath) throw privateProjectCheckoutRefusal();
      return canonicalRoot;
    }),
    acquireLocalRoot: request => call(async () => {
      assertLocalRoot(request.canonicalRoot); context.onEffectsIssued();
      const signal = request.signal ? AbortSignal.any([request.signal, context.signal]) : context.signal;
      const result = await rootOwnershipManager.tryAcquire({ ...request, signal });
      if ('kind' in result) return result;
      for (const entry of localRoots.values()) {
        if (entry.rootPath === request.canonicalRoot) entry.ownership = result;
      }
      const release = async () => {
        await result.release();
        for (const entry of localRoots.values()) {
          if (entry.ownership === result) delete entry.ownership;
        }
      };
      return { ...result, release, dispose: release };
    }),
    openLocalWorkspaceAgentIngress: request => call(async () => {
      assertLocalRoot(request.canonicalRoot, request.workspaceRefId);
      const ingress = await authority.openLocalWorkspaceAgentIngress(request);
      return { ...ingress, dispose: ingress.close };
    }),
    releaseBootstrapHere: (request, signal, ingress, admitted) => call(async () => {
      assertBoundId(request.targetWorkspaceRefId); return authority.releaseBootstrapHere(request, signal, ingress, admitted);
    }),
    acquireWorkspaceSyncMachineIngress: request => call(async () => {
      const ingress = await authority.acquireWorkspaceSyncMachineIngress(request);
      return { ...ingress, dispose: ingress.close };
    }),
    authorizeWorkspaceSyncMachineAgent: request => call(() => authority.authorizeWorkspaceSyncMachineAgent(request)),
    reconcileRetainedBootstraps: () => call(() => authority.reconcileRetainedBootstraps()),
    releaseAllRetainedBootstraps: () => call(() => authority.releaseAllRetainedBootstraps()),
    recoverConflictResolutionHere: (request, signal, recoveryContext) => call(async () => {
      const localResolutionEndpoint = recoveryContext?.localResolutionEndpoint;
      assertLocalRoot(localRoots.get(request.targetWorkspaceRefId)?.rootPath ?? '', request.targetWorkspaceRefId);
      if (localResolutionEndpoint) assertLocalRoot(localResolutionEndpoint.canonicalRoot, request.targetWorkspaceRefId);
      context.onEffectsIssued();
      return authority.recoverConflictResolutionHere(request, signal, { localResolutionEndpoint });
    }),
    prepareSourceSeedExport: request => call(async () => {
      assertLocalRoot(request.sourcePath);
      const { createWorkspaceSyncSeedExport, resolveWorkspaceSyncSeedTransfer } = await import('@/workspaces/sync/workspaceSyncSeedTransfer');
      const built = await createWorkspaceSyncSeedExport({ operationId: request.operationId, activeServerDir: stateDirectory,
        sourcePath: request.sourcePath, workspaceTransfer: resolveWorkspaceSyncSeedTransfer(request.contentPolicy, request.exclusionCandidates), registry: await readScmRegistry() });
      sourceSeeds.set(request.operationId, { scope: built.onDemandScope, ...(built.payloadSource.dispose ? { dispose: built.payloadSource.dispose } : {}) });
      return new Uint8Array(built.payloadSource.payload);
    }),
    materializeCapturedSeed: request => call(async () => {
      context.signal.throwIfAborted();
      context.onEffectsIssued();
      const { materializeWorkspaceSyncSeedExport } = await import('@/workspaces/sync/workspaceSyncSeedTransfer');
      capturedSeed = await materializeWorkspaceSyncSeedExport({ operationId: request.operationId,
        targetPath: targetRoot, signal: context.signal,
        requestPayload: async payload => {
          const source = await request.resolvePayloadSource({ transferId: payload.transferId });
          try {
            const { writeTransferPayloadSourceToFile } = await import('@/machines/transfer/transferPayloadFileSink');
            return await writeTransferPayloadSourceToFile({ ...payload, source: { kind: 'native', sizeBytes: source.sizeBytes,
              manifestHash: source.manifestHash, readChunk: async chunk => Buffer.from(await source.readChunk(chunk)) } });
          } finally {
            await source.dispose().catch(() => logger.warnLocalFile('[Workspace Sync] Captured seed payload cleanup failed'));
          }
        },
        materializeWorkspaceExportArtifacts: async payload => {
          const { materializeWorkspaceExportArtifactsWithScmWorkspace } = await import('@/scm/workspace/workspaceExportMaterialization');
          return materializeWorkspaceExportArtifactsWithScmWorkspace({ ...payload, registry: await readScmRegistry() });
        },
      });
      const custody = capturedSeed;
      return { dispose: async () => { await custody.abort(); if (capturedSeed === custody) capturedSeed = undefined; } };
    }),
    prepareSourceConflictResolutionExport: request => call(async () => {
      assertBoundId(request.sourceWorkspaceRefId);
      const built = await authority.prepareConflictResolutionExport(request);
      sourceSeeds.set(request.operationId, { scope: built.onDemandScope, actionReceiptId: request.actionReceiptId, ...(built.payloadSource.dispose ? { dispose: built.payloadSource.dispose } : {}) });
      const { readTransferPayloadChunk, resolveTransferPayloadSizeBytes } = await import('@/machines/transfer/transferPayloadSource');
      return { payload: new Uint8Array(await readTransferPayloadChunk({ source: built.payloadSource, offset: 0,
        length: await resolveTransferPayloadSizeBytes(built.payloadSource) })), blobs: built.blobs };
    }),
    readSourceSeedBlob: request => call(async () => {
      const seed = sourceSeeds.get(request.operationId)?.scope;
      if (!seed?.allowTransferId(request.transferId)) throw privateProjectCheckoutRefusal();
      const source = await seed.resolvePayloadSourceOnOpen({ transferId: request.transferId, requestBody: undefined });
      const { readTransferPayloadChunk } = await import('@/machines/transfer/transferPayloadSource');
      return new Uint8Array(await readTransferPayloadChunk({ source, offset: request.offset, length: request.length }));
    }),
    releaseSourceSeedExport: request => call(async () => {
      const entry = sourceSeeds.get(request.operationId);
      sourceSeeds.delete(request.operationId);
      await entry?.dispose?.();
    }),
    stageConflictResolutionHere: (request, signal) => call(async () => {
      assertBoundId(request.targetWorkspaceRefId); context.onEffectsIssued();
      return authority.stageConflictResolutionHere(request, signal);
    }),
    applyStagedConflictResolutionHere: (request, signal) => call(async () => {
      assertBoundId(request.targetWorkspaceRefId); context.onEffectsIssued();
      return authority.applyStagedConflictResolutionHere(request, signal);
    }),
    discardStagedConflictResolutionHere: (request, signal) => call(async () => {
      assertBoundId(request.targetWorkspaceRefId); return authority.discardStagedConflictResolutionHere(request, signal);
    }),
    releaseConflictResolutionCaptureHere: request => call(async () => {
      await authority.releaseConflictResolutionCaptureHere(request);
      const removed: Array<(() => Promise<void> | void) | undefined> = [];
      for (const [operationId, entry] of sourceSeeds) {
        if (entry.actionReceiptId === request.actionReceiptId) {
          sourceSeeds.delete(operationId);
          removed.push(entry.dispose);
        }
      }
      await Promise.allSettled(removed.map(dispose => dispose?.()));
    }),
    readFileHere: (request, signal, _context, admittedWriterRead) => call(async () => {
      assertBoundId(request.workspaceRefId);
      return authority.readFileHere(request, signal, undefined, admittedWriterRead);
    }),
    observeEntryHere: (request, signal, _context, admittedWriterRead) => call(async () => {
      assertBoundId(request.workspaceRefId);
      return authority.observeEntryHere(request, signal, undefined, admittedWriterRead);
    }),
    replaceSnapshot: next => call(async () => { replaceSnapshot(next); }),
    inspectCheckout: subdir => call(async () => {
      if (configuration.localManagedTarget) {
        if (await realpath(targetRoot) !== targetRoot) throw privateProjectCheckoutRefusal();
        const { materializeProjectCheckout } = await import('./materializeProjectCheckout');
        return materializeProjectCheckout({ materialization: { kind: 'attach' }, sourceDirectory: targetRoot,
          sourceRootPath: targetRoot, subdir, signal: context.signal });
      }
      const { executeWorkspaceCheckoutEffect } = await import('./workspaceEffect');
      return executeWorkspaceCheckoutEffect({ ...checkout, existingRootPath: targetRoot,
        request: { ...checkout.request, source: { kind: 'workspace', workspaceId: checkout.workspaceRefId }, materialization: { kind: 'attach' }, subdir } }, context);
    }),
    dispose: () => disposal ??= (async () => {
      try {
        const retainedSeeds = [...sourceSeeds.values()];
        sourceSeeds.clear();
        await Promise.allSettled(retainedSeeds.map(entry => entry.dispose?.()));
        await authority.releaseAllRetainedBootstraps();
        for (const root of localRoots.values()) {
          await root.ownership?.release();
          delete root.ownership;
        }
        await capturedSeed?.abort();
      } finally {
        await registryPromise?.then(registry => registry.dispose(), () => undefined)
          .catch(() => logger.warnLocalFile('[Workspace Sync] SCM registry cleanup failed'));
      }
    })(),
  };
}
