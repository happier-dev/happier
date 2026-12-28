import { resolveWorkspaceSyncNativeRuntime } from '@/workspaces/sync/workspaceSyncNativeRuntime';
import {
  assertMutagenEngineArtifactPayload,
  ensureInstalledFirstPartyComponent,
  resolveInstalledFirstPartyComponentPaths,
  resolveMutagenEngineArtifactPaths,
  resolveMutagenEngineArtifactTarget,
  resolveMutagenEngineDataLayout,
  type MutagenEngineArtifactTarget,
} from '@happier-dev/cli-common/firstPartyRuntime';
import type { PublicReleaseRingId } from '@happier-dev/release-runtime/releaseRings';
import type { WorkspaceSyncCopyOnceV1, WorkspaceSyncRelationshipV1, WorkspaceSyncRuntimeReadinessV1, WorkspaceSyncStatusV1 } from '@happier-dev/protocol';
import { randomBytes, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import {
  getActiveProjectAccountRowsSnapshot,
  subscribeActiveProjectAccountRowsSnapshot,
  type ActiveProjectAccountRowsSnapshot,
  type ProjectAccountRowsSnapshotListener,
} from '@/workspaces/projectAccountRows';
import {
  WorkspaceSyncController,
  type WorkspaceSyncControllerOptions,
  type WorkspaceSyncLocalAgentStreamOpen,
  type WorkspaceSyncConflictResolutionAuthorizationAssert,
  type WorkspaceSyncOwnedLocalAgent,
  type WorkspaceSyncResolvedRef,
  type WorkspaceSyncTargetFileRead,
  type WorkspaceSyncTargetEntryObserve,
} from '@/workspaces/sync/workspaceSyncController';
import {
  createWorkspaceSyncHandoffAdapter,
  type PrepareWorkspaceSyncHandoffInput,
  type WorkspaceSyncHandoffAdapter,
  type WorkspaceSyncHandoffAdapterDeps,
} from '@/workspaces/sync/workspaceSyncHandoffAdapter';
import { createWorkspaceSyncMutagenAdapter } from '@/workspaces/sync/workspaceSyncMutagenAdapter';
import {
  ensureProtectedLocalStateDirectory,
  type WindowsProtectedLocalStateAclBoundary,
} from '@/utils/fs/protectedLocalState';
import type {
  WorkspaceRootOwnershipHandle,
  WorkspaceRootOwnershipManager,
} from '@/workspaces/sync/workspaceSyncRootOwnership';
import {
  WorkspaceSyncSidecarLifecycle,
  type SpawnWorkspaceSyncSidecar,
  type WorkspaceSyncSidecarLifecycleDependencies,
} from '@/workspaces/sync/workspaceSyncSidecarLifecycle';
import type { ManagedWorkspaceSync } from '@/workspaces/sync/workspaceSyncTypes';
import type { WorkspaceSyncRelationshipOwner } from '@/workspaces/sync/workspaceSyncRelationshipOwner';
import type { Duplex } from 'node:stream';
import type { HappierProcessRootSource } from '@/daemon/processes/roots/listHappierProcessRoots';

type InstalledPaths = Readonly<{ currentPath: string; resolvedCurrentPath: string | null }>;
type ArtifactPaths = Readonly<{ managerPath: string; agentPath: string }>;
type ArtifactManifest = Readonly<{ engineVersion: string; protocolEpoch: string }>;
type DataLayout = Readonly<{ rootDir: string; dataDir: string; brokerDir: string }>;

export type LaunchWorkspaceSyncLocalAgent = (input: Readonly<{
  executablePath: string;
  args: readonly string[];
  /** The same private Mutagen state root used by this daemon's sidecar. */
  dataDirectory: string;
  signal?: AbortSignal;
  environment?: never;
}>) => Promise<WorkspaceSyncOwnedLocalAgent>;

export type DaemonWorkspaceSyncRuntimeDependencies = Readonly<{
  daemonDataRoot: string;
  localServerId: string;
  localMachineId: string;
  releaseChannel: PublicReleaseRingId;
  resolveWorkspaceRef(id: string, copyOperationId?: string): WorkspaceSyncResolvedRef | null | Promise<WorkspaceSyncResolvedRef | null>;
  rootOwnershipManager: WorkspaceRootOwnershipManager;
  prepareRelationshipTarget: NonNullable<WorkspaceSyncControllerOptions['prepareRelationshipTarget']>;
  recoverCopyOnceTarget?(operation: WorkspaceSyncCopyOnceV1): Promise<Readonly<{
    release(reason: 'abort' | 'commit'): Promise<void>;
  }>>;
  borrowLinkedSourceRoot?: WorkspaceSyncControllerOptions['borrowLinkedSourceRoot'];
  /** A guest's link on this computer whose rows could not be read yet. */
  isPrivateLinkWaiting?(relationshipId: string): boolean;
  bootstrap: WorkspaceSyncHandoffAdapterDeps['bootstrap'];
  createBroker: WorkspaceSyncSidecarLifecycleDependencies['createBroker'];
  spawnSidecar: SpawnWorkspaceSyncSidecar;
  launchLocalAgent: LaunchWorkspaceSyncLocalAgent;
  openPrivateLocalWorkspaceAgentStream?: WorkspaceSyncControllerOptions['openPrivateLocalWorkspaceAgentStream'];
  openManagedWorkspaceAgentStream?: WorkspaceSyncControllerOptions['openManagedWorkspaceAgentStream'];
  admitRelationshipTransfer?: WorkspaceSyncControllerOptions['admitRelationshipTransfer'];
  resolvePrivateWorkspaceRoot?: WorkspaceSyncControllerOptions['resolvePrivateWorkspaceRoot'];
  stopRetainedNativeProcesses?: () => Promise<void>;
  openMachineCarrierTunnel?: WorkspaceSyncControllerOptions['openMachineCarrierTunnel'];
  handoffRelationshipController?: WorkspaceSyncHandoffAdapterDeps['relationshipController'];
  handoffPrepareBetween?: WorkspaceSyncHandoffAdapterDeps['prepareBetween'];
  resolveHandoffExecutionInput?: WorkspaceSyncHandoffAdapterDeps['resolveExecutionInput'];
  relationshipOwner?: Pick<WorkspaceSyncRelationshipOwner, 'materializeEndpoints' | 'prepareCreate'>;
  preparePrivateExecution?: WorkspaceSyncHandoffAdapterDeps['preparePrivateExecution'];
  resolveHandoffRelationshipOwner?: WorkspaceSyncHandoffAdapterDeps['resolveRelationshipOwner'];
  stageConflictResolutionAtTarget?: NonNullable<WorkspaceSyncControllerOptions['stageConflictResolutionAtTarget']>;
  applyStagedConflictResolutionAtTarget?: NonNullable<WorkspaceSyncControllerOptions['applyStagedConflictResolutionAtTarget']>;
  discardStagedConflictResolutionAtTarget?: NonNullable<WorkspaceSyncControllerOptions['discardStagedConflictResolutionAtTarget']>;
  releaseConflictResolutionCaptureAtSource?: NonNullable<WorkspaceSyncControllerOptions['releaseConflictResolutionCaptureAtSource']>;
  recoverConflictResolutionAtTarget?: NonNullable<WorkspaceSyncControllerOptions['recoverConflictResolutionAtTarget']>;
  readFileAtTarget?: WorkspaceSyncTargetFileRead;
  observeEntryAtTarget?: WorkspaceSyncTargetEntryObserve;
  assertConflictResolutionAuthorized?: WorkspaceSyncConflictResolutionAuthorizationAssert;
  getProjectSnapshot?: () => ActiveProjectAccountRowsSnapshot | null;
  subscribeProjectSnapshot?: (listener: ProjectAccountRowsSnapshotListener) => () => void;
  subscribeMachineAvailable?: (listener: (machineId: string) => void) => () => void;
  resolveInstalledComponentPaths?: (input: Readonly<{ componentId: 'mutagen-engine'; channel: PublicReleaseRingId }>) => InstalledPaths;
  ensureInstalledComponent?: typeof ensureInstalledFirstPartyComponent;
  resolveArtifactPaths?: (payloadRoot: string, targetTriple: MutagenEngineArtifactTarget) => ArtifactPaths;
  assertArtifactPayload?: (input: Readonly<{ payloadRoot: string; targetTriple: MutagenEngineArtifactTarget; engineVersion?: string }>) => ArtifactManifest | Promise<ArtifactManifest>;
  resolveArtifactTarget?: () => MutagenEngineArtifactTarget;
  resolveDataLayout?: (input: Readonly<{ daemonDataRoot: string; stackDevTargetMutagenDataDir?: string | null }>) => DataLayout;
  platform?: NodeJS.Platform;
  windowsAclBoundary?: WindowsProtectedLocalStateAclBoundary;
  ensurePrivateDirectory?: (path: string) => Promise<void>;
  randomBytes?: (length: number) => Uint8Array;
  randomId?: () => string;
  onStatusPublished?: (status: WorkspaceSyncStatusV1) => void;
  onEngineReadinessPublished?: (readiness: WorkspaceSyncRuntimeReadinessV1['engine']) => void;
}>;

export type DaemonWorkspaceSyncRuntime = Readonly<{
  handoffAdapter: WorkspaceSyncHandoffAdapter;
  managedWorkspaceSync: ManagedWorkspaceSync;
  openExternalStream(input: Readonly<{ endpointId: string; signal?: AbortSignal }>): Promise<Duplex>;
  openRootedAgent: WorkspaceSyncLocalAgentStreamOpen;
  resolveNativeAgent(): Promise<Readonly<{ executablePath: string; sha256?: string }>>;
  reconcilePrivateRelationships(): Promise<void>;
  adoptLocalServerId(serverId: string): void;
  start(): Promise<void>;
  stop(): Promise<void>;
  readProcessRoots(): readonly HappierProcessRootSource[];
  whenProjectsSettled(target?: Readonly<{
    graphRevision: number | 'absent';
    scopeKey?: string;
    signal?: AbortSignal;
  }>): Promise<void>;
}>;

/**
 * Daemon composition root for the single workspace-sync manager, broker,
 * controller, and handoff adapter. Durable relationship authority remains in
 * Project rows and reconciliation remains in WorkspaceSyncController.
 */
export function createDaemonWorkspaceSyncRuntime(
  dependencies: DaemonWorkspaceSyncRuntimeDependencies,
): DaemonWorkspaceSyncRuntime {
  const platform = dependencies.platform ?? process.platform;
  const resolveInstalled = dependencies.resolveInstalledComponentPaths ?? resolveInstalledFirstPartyComponentPaths;
  const ensureInstalled = dependencies.ensureInstalledComponent ?? ensureInstalledFirstPartyComponent;
  const resolvePaths = dependencies.resolveArtifactPaths ?? resolveMutagenEngineArtifactPaths;
  const assertPayload = dependencies.assertArtifactPayload ?? assertMutagenEngineArtifactPayload;
  const resolveTarget = dependencies.resolveArtifactTarget ?? (() => resolveMutagenEngineArtifactTarget());
  const resolveLayout = dependencies.resolveDataLayout ?? resolveMutagenEngineDataLayout;
  const layout = resolveLayout({
    daemonDataRoot: dependencies.daemonDataRoot,
    stackDevTargetMutagenDataDir: process.env.MUTAGEN_DATA_DIRECTORY,
  });
  const getSnapshot = dependencies.getProjectSnapshot ?? getActiveProjectAccountRowsSnapshot;
  const subscribeSnapshot = dependencies.subscribeProjectSnapshot ?? subscribeActiveProjectAccountRowsSnapshot;
  let acceptedRelationships: readonly WorkspaceSyncRelationshipV1[] = [];
  let accountRowsRead = false;

  let verifiedRuntime: Promise<Readonly<{
    managerPath: string;
    agentPath: string;
    dataDir: string;
    brokerDir: string;
    manifest: ArtifactManifest;
  }>> | null = null;
  const resolveRuntime = () => {
    if (verifiedRuntime) return verifiedRuntime;
    const pending = Promise.resolve().then(async () => {
      const native = await resolveWorkspaceSyncNativeRuntime({ releaseChannel: dependencies.releaseChannel,
        resolveInstalled, ensureInstalled, resolvePaths, assertPayload, resolveTarget });
      return { ...native, dataDir: layout.dataDir, brokerDir: layout.brokerDir };
    });
    verifiedRuntime = pending;
    void pending.finally(() => {
      if (verifiedRuntime === pending) verifiedRuntime = null;
    }).catch(() => undefined);
    return pending;
  };

  let controller!: WorkspaceSyncController;
  let reconcileAfterSidecarRestart: (() => Promise<void>) | null = null;
  const lifecycle = new WorkspaceSyncSidecarLifecycle({
    resolveRuntime,
    createBroker: dependencies.createBroker,
    openExternalStream: async (context) => await controller.openExternalStream({
      endpointId: context.endpointId,
      signal: context.signal,
    }),
    spawn: dependencies.spawnSidecar,
    ensurePrivateDirectory: dependencies.ensurePrivateDirectory
      ?? (async (path) => await ensureProtectedLocalStateDirectory(path, {
        platform,
        authority: 'owned',
        ...(dependencies.windowsAclBoundary ? { windowsAclBoundary: dependencies.windowsAclBoundary } : {}),
      })),
    randomBytes: dependencies.randomBytes ?? ((length) => randomBytes(length)),
    randomId: dependencies.randomId ?? randomUUID,
    onRestartReady: async () => {
      if (!reconcileAfterSidecarRestart) {
        throw new Error('Workspace sync restart reconciliation is unavailable');
      }
      await reconcileAfterSidecarRestart();
    },
    ...(dependencies.onEngineReadinessPublished
      ? { onReadinessChanged: dependencies.onEngineReadinessPublished }
      : {}),
  });
  const adapter = createWorkspaceSyncMutagenAdapter({
    send: async (command, signal, operationId) => await lifecycle.command(command, signal, operationId),
    resolveWorkspaceRef: (id, operationId) => controller
      ? controller.resolveWorkspaceRef(id, operationId)
      : dependencies.resolveWorkspaceRef(id, operationId),
    // A link still in the rows but left out by the controller waits too: its folders are not known yet.
    isDefinitionUnreadable: relationshipId => !accountRowsRead || dependencies.isPrivateLinkWaiting?.(relationshipId) === true
      || acceptedRelationships.some(relationship => relationship.relationshipId === relationshipId
        && relationship.controllerMachineId === dependencies.localMachineId),
  });
  const openRootedAgent: WorkspaceSyncLocalAgentStreamOpen = async (input) => {
    const runtime = await resolveRuntime();
    return await dependencies.launchLocalAgent({
      executablePath: runtime.agentPath,
      args: ['synchronizer', '--external', '--root', input.canonicalRoot],
      dataDirectory: runtime.dataDir,
      ...(input.signal ? { signal: input.signal } : {}),
    });
  };
  controller = new WorkspaceSyncController({
    adapter,
    lifecycle,
    localServerId: dependencies.localServerId,
    localMachineId: dependencies.localMachineId,
    resolveWorkspaceRef: dependencies.resolveWorkspaceRef,
    rootOwnershipManager: dependencies.rootOwnershipManager,
    resolveRelationshipDefinition: (relationshipId) => {
      const matches = (resolveRelationships(acceptedRelationships) ?? []).filter((candidate) => (
        candidate.relationshipId === relationshipId
        && candidate.enabled
        && candidate.controllerMachineId === dependencies.localMachineId
      ));
      return matches.length > 0 && matches.every(candidate => isDeepStrictEqual(candidate, matches[0])) ? matches[0]! : null;
    },
    resolveAllRelationshipDefinitions: () => {
      return resolveRelationships(getSnapshot()?.relationships ?? null);
    },
    prepareRelationshipTarget: dependencies.prepareRelationshipTarget,
    ...(dependencies.recoverCopyOnceTarget ? { recoverCopyOnceTarget: dependencies.recoverCopyOnceTarget } : {}),
    ...(dependencies.borrowLinkedSourceRoot ? { borrowLinkedSourceRoot: dependencies.borrowLinkedSourceRoot } : {}),
    ...(dependencies.openMachineCarrierTunnel ? { openMachineCarrierTunnel: dependencies.openMachineCarrierTunnel } : {}),
    openLocalWorkspaceAgentStream: openRootedAgent,
    openPrivateLocalWorkspaceAgentStream: dependencies.openPrivateLocalWorkspaceAgentStream,
    openManagedWorkspaceAgentStream: dependencies.openManagedWorkspaceAgentStream,
    admitRelationshipTransfer: dependencies.admitRelationshipTransfer,
    resolvePrivateWorkspaceRoot: dependencies.resolvePrivateWorkspaceRoot,
    ...(dependencies.stageConflictResolutionAtTarget ? { stageConflictResolutionAtTarget: dependencies.stageConflictResolutionAtTarget } : {}),
    ...(dependencies.applyStagedConflictResolutionAtTarget ? { applyStagedConflictResolutionAtTarget: dependencies.applyStagedConflictResolutionAtTarget } : {}),
    ...(dependencies.discardStagedConflictResolutionAtTarget ? { discardStagedConflictResolutionAtTarget: dependencies.discardStagedConflictResolutionAtTarget } : {}),
    ...(dependencies.releaseConflictResolutionCaptureAtSource ? { releaseConflictResolutionCaptureAtSource: dependencies.releaseConflictResolutionCaptureAtSource } : {}),
    ...(dependencies.recoverConflictResolutionAtTarget ? { recoverConflictResolutionAtTarget: dependencies.recoverConflictResolutionAtTarget } : {}),
    ...(dependencies.readFileAtTarget ? { readFileAtTarget: dependencies.readFileAtTarget } : {}),
    ...(dependencies.observeEntryAtTarget ? { observeEntryAtTarget: dependencies.observeEntryAtTarget } : {}),
    ...(dependencies.assertConflictResolutionAuthorized ? { assertConflictResolutionAuthorized: dependencies.assertConflictResolutionAuthorized } : {}),
    ...(dependencies.onStatusPublished ? { onStatusPublished: dependencies.onStatusPublished } : {}),
    onRelationshipOwnershipLost: () => { void applySnapshot(getSnapshot()); },
  });
  const handoffAdapter = createWorkspaceSyncHandoffAdapter({
    sync: controller,
    ...(dependencies.handoffRelationshipController
      ? { relationshipController: dependencies.handoffRelationshipController }
      : {}),
    ...(dependencies.handoffPrepareBetween ? { prepareBetween: dependencies.handoffPrepareBetween } : {}),
    ...(dependencies.resolveHandoffExecutionInput ? { resolveExecutionInput: dependencies.resolveHandoffExecutionInput } : {}),
    ...(dependencies.relationshipOwner ? { relationshipOwner: dependencies.relationshipOwner } : {}),
    ...(dependencies.preparePrivateExecution ? { preparePrivateExecution: dependencies.preparePrivateExecution } : {}),
    ...(dependencies.resolveHandoffRelationshipOwner ? { resolveRelationshipOwner: dependencies.resolveHandoffRelationshipOwner } : {}),
    bootstrap: dependencies.bootstrap,
  });

  let unsubscribe: (() => void) | null = null;
  let projectTail: Promise<void> = Promise.resolve();
  let projectQueueRevision = 0;
  let reconciledSnapshot: ActiveProjectAccountRowsSnapshot | null = null;
  let reconciliationRequired = true;
  const projectQueueWaiters = new Set<() => void>();
  let startPromise: Promise<void> | null = null;
  let stopPromise: Promise<void> | null = null;
  let started = false;
  let stopped = false;

  function resolveRelationships(installed: readonly WorkspaceSyncRelationshipV1[] | null): readonly WorkspaceSyncRelationshipV1[] | null {
    const privateSnapshots = handoffAdapter.listPrivateExecutions?.().flatMap(retained => {
      const snapshot = retained.execution.getSnapshot?.();
      return snapshot && retained.relationshipId ? [{ snapshot, relationshipId: retained.relationshipId }] : [];
    }) ?? [];
    if (!installed && !privateSnapshots.length) return null;
    const relationships = new Map((installed ?? []).map(relationship => [relationship.relationshipId, relationship]));
    for (const { snapshot, relationshipId } of privateSnapshots) {
      // The retained Account snapshot owns this relationship, including its
      // removal; an older installed projection must not resurrect it.
      relationships.delete(relationshipId);
      const relationship = snapshot.relationships.find(candidate => candidate.relationshipId === relationshipId);
      if (relationship) relationships.set(relationshipId, relationship);
    }
    return [...relationships.values()];
  }
  const readRelationships = (snapshot: ActiveProjectAccountRowsSnapshot | null): readonly WorkspaceSyncRelationshipV1[] => {
    const relationships = resolveRelationships(snapshot?.relationships ?? null);
    if (!relationships) throw Object.assign(new Error('Project rows are unavailable'), { code: 'project_account_rows_unavailable' });
    return relationships;
  };

  const applySnapshot = (
    observed: ActiveProjectAccountRowsSnapshot | null,
    options?: Readonly<{ force?: boolean; availableMachineId?: string }>,
  ): Promise<void> => {
    const next = projectTail.catch(() => undefined).then(async () => {
      const { force, availableMachineId } = options ?? {};
      if (availableMachineId !== undefined
        && (stopped || !await controller.hasOfflineRelationshipWith(availableMachineId))) return;
      const snapshot = availableMachineId === undefined ? observed : getSnapshot();
      // Account refreshes also contain other controllers' relationships. Only
      // an empty local controller can settle equal inputs without native work;
      // installed relationships still need their bootstrap/custody lifecycle.
      if (!force && !reconciliationRequired && snapshot && reconciledSnapshot
        && snapshot.relationships.every(relationship => relationship.controllerMachineId !== dependencies.localMachineId)
        && snapshot.scopeKey === reconciledSnapshot.scopeKey
        && isDeepStrictEqual(snapshot.workspaceRefs, reconciledSnapshot.workspaceRefs)
        && isDeepStrictEqual(snapshot.relationships, reconciledSnapshot.relationships)) {
        const activity = await controller.activity.read();
        if (activity.coverage === 'complete' && activity.items.length === 0) {
          reconciledSnapshot = snapshot;
          return;
        }
      }
      // Withdrawal, failures and partial recovery must remain retryable, even
      // when the next observation has the same desired inputs.
      reconciliationRequired = true;
      const relationships = readRelationships(snapshot);
      acceptedRelationships = relationships;
      accountRowsRead = snapshot !== null;
      const statuses = await lifecycle.runReconciliation(async () => await controller.rehydrateFromSettings(relationships));
      reconciledSnapshot = snapshot;
      reconciliationRequired = statuses.some(status => status.state === 'error' || status.errorCode !== undefined);
    });
    projectTail = next;
    projectQueueRevision += 1;
    for (const resolve of projectQueueWaiters) resolve();
    projectQueueWaiters.clear();
    void next.catch(() => undefined);
    return next;
  };
  reconcileAfterSidecarRestart = async () => await applySnapshot(getSnapshot(), { force: true });

  const start = (): Promise<void> => {
    if (started) return Promise.resolve();
    if (stopped) return Promise.reject(new Error('Daemon workspace sync runtime is stopped'));
    if (startPromise) return startPromise;
    const pending = (async () => {
      if (!unsubscribe) {
        const unsubscribeSnapshot = subscribeSnapshot((_previous, next) => { void applySnapshot(next); });
        const unsubscribeMachine = dependencies.subscribeMachineAvailable?.(availableMachineId => {
          void applySnapshot(null, { availableMachineId });
        });
        unsubscribe = () => {
          unsubscribeMachine?.();
          unsubscribeSnapshot();
        };
      }
      await applySnapshot(getSnapshot());
      started = true;
    })();
    startPromise = pending;
    void pending.finally(() => {
      if (startPromise === pending && !started) startPromise = null;
    }).catch(() => undefined);
    return pending;
  };

  const stop = (): Promise<void> => {
    if (stopPromise) return stopPromise;
    stopped = true;
    for (const resolve of projectQueueWaiters) resolve();
    projectQueueWaiters.clear();
    stopPromise = (async () => {
      await startPromise?.catch(() => undefined);
      unsubscribe?.();
      unsubscribe = null;
      await projectTail.catch(() => undefined);
      const cleanupResults = await Promise.allSettled([
        controller.shutdown(),
        dependencies.stopRetainedNativeProcesses?.() ?? Promise.resolve(),
      ]);
      const cleanupFailures = cleanupResults.flatMap((result) => (
        result.status === 'rejected' ? [result.reason] : []
      ));
      if (cleanupFailures.length === 1) throw cleanupFailures[0];
      if (cleanupFailures.length > 1) {
        throw new AggregateError(cleanupFailures, 'Daemon workspace sync runtime cleanup failed');
      }
      started = false;
    })().catch((error: unknown) => {
      stopPromise = null;
      throw error;
    });
    return stopPromise;
  };

  const matchesReconciliationTarget = (
    snapshot: ActiveProjectAccountRowsSnapshot | null,
    target: Readonly<{ graphRevision: number | 'absent'; scopeKey?: string }>,
  ): boolean => snapshot !== null
    && (target.graphRevision === 'absent'
      || (snapshot.graphRevision !== 'absent' && snapshot.graphRevision >= target.graphRevision))
    && (target.scopeKey === undefined || snapshot.scopeKey === target.scopeKey);

  const waitForProjectQueueAdvance = (revision: number, signal?: AbortSignal): Promise<void> => {
    if (projectQueueRevision > revision || stopped) return Promise.resolve();
    signal?.throwIfAborted();
    return new Promise<void>((resolve, reject) => {
      const finish = () => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      };
      const onAbort = () => {
        projectQueueWaiters.delete(finish);
        reject(signal?.reason ?? Object.assign(new Error('Workspace sync Project wait cancelled'), {
          name: 'AbortError',
          code: 'cancelled',
        }));
      };
      projectQueueWaiters.add(finish);
      signal?.addEventListener('abort', onAbort, { once: true });
      if (projectQueueRevision > revision || stopped) {
        projectQueueWaiters.delete(finish);
        finish();
      }
    });
  };

  const whenProjectsSettled = async (target?: Readonly<{
    graphRevision: number | 'absent';
    scopeKey?: string;
    signal?: AbortSignal;
  }>): Promise<void> => {
    if (!target) {
      await projectTail;
      readRelationships(getSnapshot());
      return;
    }
    readRelationships(getSnapshot());
    while (!matchesReconciliationTarget(reconciledSnapshot, target)) {
      target.signal?.throwIfAborted();
      if (stopped) throw new Error('Daemon workspace sync runtime is stopped');
      const observedRevision = projectQueueRevision;
      await projectTail;
      if (matchesReconciliationTarget(reconciledSnapshot, target)) return;
      if (projectQueueRevision > observedRevision) continue;
      const current = getSnapshot();
      if (matchesReconciliationTarget(current, target)) {
        await applySnapshot(current);
        continue;
      }
      await waitForProjectQueueAdvance(observedRevision, target.signal);
    }
    await projectTail;
  };

  return {
    handoffAdapter,
    managedWorkspaceSync: controller,
    openExternalStream: async (input) => await controller.openExternalStream(input),
    openRootedAgent,
    resolveNativeAgent: async () => {
      const resolved = await resolveRuntime();
      const sha256 = 'agentSha256' in resolved.manifest && typeof resolved.manifest.agentSha256 === 'string'
        ? resolved.manifest.agentSha256
        : undefined;
      return { executablePath: resolved.agentPath, ...(sha256 ? { sha256 } : {}) };
    },
    reconcilePrivateRelationships: async () => await applySnapshot(getSnapshot(), { force: true }),
    adoptLocalServerId: serverId => { controller.adoptLocalServerId(serverId); },
    readProcessRoots: () => lifecycle.readProcessRoots(),
    start,
    stop,
    whenProjectsSettled,
  };
}
