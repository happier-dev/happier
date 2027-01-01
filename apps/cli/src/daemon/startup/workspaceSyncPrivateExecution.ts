import { assertWorkspaceSyncSeedExportSucceeded, prepareAdmittedWorkspaceSyncTransfer, prepareSignedWorkspaceSyncSeed,
  projectWorkspaceSyncWriterTargetContext } from '@/workspaces/sync/workspaceSyncSeedTransfer';
import {
  createDirectTransferCopy,
  parsePreparedDirectTransferExport,
} from '@/workspaces/sync/directTransferSeedClient';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { ActiveProjectAccountRowsSnapshot } from '@/workspaces/projectAccountRows';
import type { PrepareWorkspaceSyncPrivateExecutionInput, WorkspaceSyncPrivateExecution } from '@/workspaces/sync/workspaceSyncHandoffAdapter';
import { logger } from '@/ui/logger';
import type { DaemonProjectCopyFiles, PrivateProjectSyncNetwork } from '@/workspaces/activation/privateProjectSyncEffect';
import { privateSyncEffectError } from '@/workspaces/activation/privateSyncEffectError';
import type { WorkspaceSyncMachineTunnelOpen } from '@/workspaces/sync/workspaceSyncMachineCarrierStream';
import { resolveAgentIsolationMemberNativeAgent } from '@/daemon/agentIsolation/memberCliRuntime';
import type { ProductionDaemonWorkspaceSyncFactories, createProductionDaemonWorkspaceSyncRuntime } from './createProductionDaemonWorkspaceSyncRuntime';
import type { RpcHandlerContext } from '@/api/rpc/types';

type ResolvedHostNativeAgent = Readonly<{ executablePath: string; sha256?: string }>;

type PrivateExecutionDependencies = Readonly<{
  resolveNativeAgent(): Promise<ResolvedHostNativeAgent>;
  memberCliExecutablePath?: string;
  daemonFiles?: DaemonProjectCopyFiles;
  refreshProjectRows: ProductionDaemonWorkspaceSyncFactories['refreshProjectRows'];
  callMachineRpc: ProductionDaemonWorkspaceSyncFactories['callMachineRpc'];
  openMachineCarrierTunnel?: WorkspaceSyncMachineTunnelOpen;
  callWorkspaceSeedExport?: Parameters<typeof createProductionDaemonWorkspaceSyncRuntime>[0]['callWorkspaceSeedExport'];
  readChildMachineFacts: NonNullable<PrivateProjectSyncNetwork['readChildMachineFacts']>;
  readExpectedMachineEndpoint?: PrivateProjectSyncNetwork['readExpectedMachineEndpoint'];
}>;

const unavailable = (): Error =>
  Object.assign(new Error('The private Workspace Sync source is unavailable'), { code: 'target_bootstrap_offline' });

/** One signed SOURCE export owner for host and managed-member receivers. */
export function createPrivateWorkspaceSyncSourceSeedPreparation(request: Readonly<{
  targetMachineId: string;
  credentials: PrepareWorkspaceSyncPrivateExecutionInput['credentials'];
  getTargetPhaseContext(): RpcHandlerContext | undefined;
  onPreparedSizeBytes?(sizeBytes: number): void;
}>, dependencies: Pick<PrivateExecutionDependencies, 'openMachineCarrierTunnel' | 'callWorkspaceSeedExport' | 'callMachineRpc'>): PrivateProjectSyncNetwork['prepareSourceSeed'] {
  const prepare: PrivateProjectSyncNetwork['prepareSourceSeed'] = async seed => {
    const openCarrier = dependencies.openMachineCarrierTunnel;
    const context = request.getTargetPhaseContext();
    const credentials = request.credentials;
    const seedRequest = {
      t: 'workspace_sync_seed_v1' as const, operationId: seed.operationId, sourceWorkspaceRefId: seed.sourceWorkspaceRefId,
      targetMachineId: request.targetMachineId, seedRequestKey: seed.seedRequestKey, contentPolicy: seed.contentPolicy,
      ...(seed.exclusionCandidates ? { exclusionCandidates: seed.exclusionCandidates } : {}),
    };
    const isHandoffSourceRoot = context?.workspaceSyncSourceWriterTargetRouting === undefined
      && context?.callerInputAuthorization?.binding.actionId === 'session.handoff'
      && !context.callerInputAuthorization.binding.handoffContinuation
      && !context.callerInputAuthorization.binding.handoffPreflight
      && context.callerInputAuthorization.binding.machineId === seed.sourceMachineId
      && context.callerInputAuthorization.binding.handoffAdmission?.sourceMachineId === seed.sourceMachineId
      && context.callerInputAuthorization.binding.handoffAdmission?.targetMachineId === request.targetMachineId
      && (!context.machineAdmission
        || context.callerInputAuthorization.binding.accountId === context.machineAdmission.actorAccountId);
    // The Account's other computer asked with that Account's own sign-in; its files come the same way.
    const isAccountSource = context?.workspaceSyncSourceWriterTargetRouting === undefined && context?.workspaceSyncTargetRouting === undefined
      && context?.callerInputAuthorization === undefined;
    if ((seed.sourceMachineId !== request.targetMachineId && !openCarrier)
      || !context || (!isHandoffSourceRoot && !isAccountSource && !dependencies.callWorkspaceSeedExport)) {
      throw unavailable();
    }
    const prepareRestrictedSeed = async () => {
      const target = projectWorkspaceSyncWriterTargetContext(context, request.targetMachineId);
      const callExport = dependencies.callWorkspaceSeedExport;
      if (!target.workspaceSyncSourceWriterTargetRouting || !target.workspaceSyncTargetRouting || !callExport) throw unavailable();
      return prepareAdmittedWorkspaceSyncTransfer({
        sourceMachineId: seed.sourceMachineId, request: seedRequest, openTunnel: openCarrier,
        ...(seed.signal ? { signal: seed.signal } : {}),
        callExport: carrier => callExport({
          machineId: seed.sourceMachineId, request: seedRequest, carrier, ...(seed.signal ? { signal: seed.signal } : {}),
        }, target),
      });
    };
    const { result: raw, tunnel: issuedTunnel } = !credentials ? await prepareRestrictedSeed()
      : isHandoffSourceRoot || isAccountSource
      ? {
          result: await dependencies.callMachineRpc({
            credentials,
            machineId: seed.sourceMachineId,
            method: RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_PREPARE,
            request: seedRequest,
            timeoutMs: null,
            ...(seed.signal ? { signal: seed.signal } : {}),
          }),
          tunnel: undefined,
        }
      : await prepareSignedWorkspaceSyncSeed({
          sourceMachineId: seed.sourceMachineId,
          request: seedRequest,
          context, callExport: dependencies.callWorkspaceSeedExport!, openTunnel: openCarrier,
          ...(seed.signal ? { signal: seed.signal } : {}),
        });
    try {
      assertWorkspaceSyncSeedExportSucceeded(raw);
      const parsed = parsePreparedDirectTransferExport({
        raw,
        expectedTransferId: seed.operationId,
        createInvalidError: () => unavailable(),
      });
      try { request.onPreparedSizeBytes?.(parsed.sizeBytes); }
      catch { logger.warnLocalFile('[Workspace Sync] Failed to publish source seed progress'); }
      const copy = createDirectTransferCopy({
        sourceCandidate: parsed.sourceCandidate,
        localMachineId: request.targetMachineId,
        sourceMachineId: seed.sourceMachineId,
        ...(issuedTunnel ? { issuedTunnel } : {}),
        ...(credentials && openCarrier ? { openCarrier } : {}),
      });
      return {
        transferId: parsed.transferId, sizeBytes: parsed.sizeBytes, manifestHash: parsed.manifestHash,
        openPayload: copy.openPayload,
        dispose: async () => {
          if (issuedTunnel) {
            // SOURCE retains and expires this publication with its existing bounded export lifecycle.
            await issuedTunnel.close();
            return;
          }
          await copy.close().catch(() => logger.warnLocalFile('[Workspace Sync] Failed to close the source seed carrier'));
          if (!credentials) throw unavailable();
          await dependencies.callMachineRpc({ credentials, machineId: seed.sourceMachineId,
            method: RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_RELEASE, request: { transferId: seed.operationId }, timeoutMs: null });
        },
      };
    } catch (error) {
      await issuedTunnel?.close().catch(() => {
        logger.warnLocalFile('[Workspace Sync] Failed to close the source seed carrier');
      });
      throw error;
    }
  };
  // The host callback crosses IPC before the member can project an ordinary Error.
  return seed => prepare(seed).catch(error => { throw privateSyncEffectError(error); });
}

/** Requester network custody stays in the host; target bytes stay in the member. */
export async function preparePrivateWorkspaceSyncExecution(request: PrepareWorkspaceSyncPrivateExecutionInput,
  dependencies: PrivateExecutionDependencies): Promise<WorkspaceSyncPrivateExecution> {
  const credentials = request.credentials;
  let snapshot: ActiveProjectAccountRowsSnapshot = request.snapshot;
  let targetPhaseContext: RpcHandlerContext | undefined = request.context;
  const projectSnapshot = (next: ActiveProjectAccountRowsSnapshot): ActiveProjectAccountRowsSnapshot => {
    if (request.input.action.kind !== 'copy_once'
      || next.workspaceRefs.some(ref => ref.id === request.input.targetWorkspaceRefId && ref.serverId === request.accountRowsCustody.serverId)) return next;
    // The finite Open accepts this already prepared native identity after its
    // copy finishes. Its operation capture owns that initial projection.
    const target = request.snapshot.workspaceRefs.find(ref => ref.id === request.input.targetWorkspaceRefId
      && ref.serverId === request.accountRowsCustody.serverId);
    return target ? { ...next, workspaceRefs: [...next.workspaceRefs, target] } : next;
  };
  const network: PrivateProjectSyncNetwork = {
    refreshProjectSnapshot: async signal => {
      if (request.deviceRows || !credentials) return snapshot;
      snapshot = projectSnapshot(await dependencies.refreshProjectRows({ credentials,
        sessionCustody: request.accountRowsCustody, serverId: request.accountRowsCustody.serverId,
        selection: { kinds: ['workspace-ref', 'relationship-graph'] }, ...(signal ? { signal } : {}) }));
      return snapshot;
    },
    readChildMachineFacts: dependencies.readChildMachineFacts,
    ...(dependencies.readExpectedMachineEndpoint ? { readExpectedMachineEndpoint: dependencies.readExpectedMachineEndpoint } : {}),
    callMachineRpc: async call => {
      if (!credentials) throw unavailable();
      return dependencies.callMachineRpc({ credentials,
        machineId: call.machineId, method: call.method, request: call.request, timeoutMs: null,
        ...(call.signal ? { signal: call.signal } : {}) });
    },
    ...(request.callTargetPhase ? { callWorkspaceTargetPhase: request.callTargetPhase } : {}),
    prepareSourceSeed: createPrivateWorkspaceSyncSourceSeedPreparation({ targetMachineId: request.input.targetMachineId,
      credentials: request.credentials, getTargetPhaseContext: () => targetPhaseContext }, dependencies),
  };
  const hostAgent = await dependencies.resolveNativeAgent();
  const agent = !dependencies.daemonFiles && request.executionIdentity?.kind === 'isolated'
    ? await resolveAgentIsolationMemberNativeAgent({
      hostAgent,
      ...(dependencies.memberCliExecutablePath ? { memberCliExecutablePath: dependencies.memberCliExecutablePath } : {}),
    })
    : { executablePath: hostAgent.executablePath };
  const nativeSync = await request.createNativeSync({ configuration: { serverId: request.accountRowsCustody.serverId,
    machineId: request.executionIdentity?.kind === 'isolated'
      ? request.executionIdentity.requester.machineId : request.input.targetMachineId,
    accountId: request.accountRowsCustody.accountId,
    snapshot, agent }, network, daemonFiles: dependencies.daemonFiles });
  return { ...(credentials ? { credentials } : {}), accountRowsCustody: request.accountRowsCustody,
    ...(request.callTargetPhase ? { callTargetPhase: request.callTargetPhase } : {}),
    ...(request.recoverConflictResolutionAtTarget ? { recoverConflictResolutionAtTarget: request.recoverConflictResolutionAtTarget } : {}),
    ...(request.executionIdentity ? { executionIdentity: request.executionIdentity } : {}), nativeSync,
    getSnapshot: () => snapshot,
    ...(request.deviceRows ? { deviceRows: request.deviceRows } : {}),
    bindTargetPhaseContext: async (context, relationship) => {
      targetPhaseContext = context;
      if (request.deviceRows && relationship) {
        snapshot = { ...snapshot, relationships: [relationship] };
        await nativeSync.replaceSnapshot(snapshot);
      }
    },
    replaceSnapshot: async next => { snapshot = projectSnapshot(next); await nativeSync.replaceSnapshot(snapshot); },
    assertTransferCurrent: request.assertTransferCurrent,
    ...(request.retainRelationship ? { retainRelationship: request.retainRelationship } : {}),
    release: request.release };
}
