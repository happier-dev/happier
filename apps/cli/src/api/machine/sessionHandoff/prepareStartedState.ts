import { readSessionDirectoryKind } from '@happier-dev/protocol/sessions/metadata/directory';
import { SessionCreationCorrespondenceV1ReadSchema } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import type { SessionHandoffMetadataV2, SessionHandoffStartRequest, SessionHandoffStatus, TransferEndpointCandidate } from '@happier-dev/protocol';
import { configuration } from '@/configuration';
import { logger } from '@/ui/logger';
import { createManagedSessionDirectories } from '@/session/creation/managedSessionDirectories';
import { createWorkspaceSyncSeedExport, resolveWorkspaceSyncSeedTransfer } from '@/workspaces/sync/workspaceSyncSeedTransfer';
import { buildSessionHandoffWorkspaceSeedTransferId } from '@/session/handoff/agentBundle/transferPublication';

import type { SessionHandoffAgentBundle } from '../../../session/handoff/types';
import type { SessionHandoffAgentBundleTransferPublication } from '../../../session/handoff/agentBundle/transferPublication';
import type { createSessionHandoffSourceExportStore } from '../../../session/handoff/state/sessionHandoffSourceExportStore';

import type { PreparedSessionHandoffSourceExport } from '@/session/handoff/agentBundle/export';

export type PrepareStartedStateCallInput = Readonly<{
  handoffId: string;
  request: SessionHandoffStartRequest;
  metadata: Record<string, unknown>;
  sourceStopState: 'stopped' | 'already_inactive';
  onProgress?: (progress: Readonly<{ currentBytes: number; totalBytes: number }>) => void;
  exportSessionBundle?: PreparedSessionHandoffSourceExport;
}>;

export type StoredHandoffState = Readonly<{
  status: SessionHandoffStatus;
  sourceMachineId?: string;
  targetMachineId?: string;
  handoffMetadataV2?: SessionHandoffMetadataV2;
}>;

export type PrepareStartedStateResult = Readonly<{
  targetPath: string;
  endpointCandidates: readonly TransferEndpointCandidate[];
  nextState: StoredHandoffState;
}>;

export async function prepareStartedState(input: Readonly<{
  activeServerDir?: string;
  sourceInstallationId?: string;
  callInput: PrepareStartedStateCallInput;
  exportSessionBundle: (
    metadata: Record<string, unknown>,
  ) => Promise<Readonly<{ agentBundle: SessionHandoffAgentBundle; targetPath: string }>>;
  sourceExportStore: ReturnType<typeof createSessionHandoffSourceExportStore>;
  buildStartPendingStatus: (input: Readonly<{
    handoffId: string;
    sourceStopState: 'stopped' | 'already_inactive';
  }>) => SessionHandoffStatus;
}>): Promise<PrepareStartedStateResult> {
  const { callInput } = input;
  if (callInput.request.stateTransfer === 'existing') {
    const targetPath = typeof callInput.request.targetPath === 'string'
      ? callInput.request.targetPath
      : typeof callInput.metadata.path === 'string' ? callInput.metadata.path.trim() : '';
    if (!targetPath) throw new Error('Session path is unavailable for handoff');
    await input.sourceExportStore.save({
      handoffId: callInput.handoffId,
      sessionId: callInput.request.sessionId,
      sourceMachineId: callInput.request.sourceMachineId,
      ...(input.sourceInstallationId ? { sourceInstallationId: input.sourceInstallationId } : {}),
      targetMachineId: callInput.request.targetMachineId,
      stateTransfer: 'existing',
      exportedAtMs: Date.now(),
    });
    return { targetPath, endpointCandidates: [], nextState: {
      status: input.buildStartPendingStatus({ handoffId: callInput.handoffId, sourceStopState: callInput.sourceStopState }),
      sourceMachineId: callInput.request.sourceMachineId, targetMachineId: callInput.request.targetMachineId,
    } };
  }
  let workspaceSeed: Awaited<ReturnType<typeof input.sourceExportStore.writeWorkspaceSeedFiles>> | undefined;
  let managedSeedStarted = false;

  try {
    if (callInput.request.targetDirectory?.kind === 'managed') {
      const activeServerDir = input.activeServerDir ?? configuration.activeServerDir;
      const path = typeof callInput.metadata.path === 'string' ? callInput.metadata.path : '';
      const correspondence = SessionCreationCorrespondenceV1ReadSchema.safeParse(callInput.metadata.sessionCreationCorrespondenceV1);
      const source = readSessionDirectoryKind(callInput.metadata) === 'managed'
        ? await createManagedSessionDirectories({ activeServerDir }).resolveForSession({
            sessionId: callInput.request.sessionId, path,
            sessionCreationTag: correspondence.success ? correspondence.data.sessionCreationTag : undefined,
          })
        : { ok: false as const, errorCode: 'SESSION_DIRECTORY_MISSING' as const };
      if (!source.ok) throw Object.assign(new Error('Managed handoff source directory is unavailable'), { code: source.errorCode });
      managedSeedStarted = true;
      const transferId = buildSessionHandoffWorkspaceSeedTransferId(callInput.handoffId);
      const copy = callInput.request.workspaceAction;
      const workspaceTransfer = copy?.kind === 'copy_once'
        ? resolveWorkspaceSyncSeedTransfer(copy.contentPolicy, copy.exclusionCandidates)
        : resolveWorkspaceSyncSeedTransfer({ selection: 'all_files', extraIgnorePatterns: [], extraIncludePatterns: [] });
      const seed = await createWorkspaceSyncSeedExport({ operationId: transferId, activeServerDir, sourcePath: source.directory,
        workspaceTransfer,
      });
      workspaceSeed = await input.sourceExportStore.writeWorkspaceSeedFiles({ handoffId: callInput.handoffId, transferId, seed });
    }
    const prepared = callInput.exportSessionBundle;
    const exported = prepared && typeof prepared !== 'function'
      ? prepared : await (prepared?.() ?? input.exportSessionBundle(callInput.metadata));

    const persistedAgentBundle = await input.sourceExportStore.writeAgentBundleFile({
      handoffId: callInput.handoffId,
      ...('writeArtifact' in exported ? { writeArtifact: exported.writeArtifact } : { agentBundle: exported.agentBundle }),
      ...(callInput.onProgress ? { onProgress: callInput.onProgress } : {}),
    });

    const agentBundleTransferPublication: SessionHandoffAgentBundleTransferPublication = {
      transferId: persistedAgentBundle.transferId,
      sizeBytes: persistedAgentBundle.sizeBytes,
      manifestHash: persistedAgentBundle.manifestHash,
    };

    await input.sourceExportStore.save({
      handoffId: callInput.handoffId,
      sessionId: callInput.request.sessionId,
      sourceMachineId: callInput.request.sourceMachineId,
      ...(input.sourceInstallationId ? { sourceInstallationId: input.sourceInstallationId } : {}),
      targetMachineId: callInput.request.targetMachineId,
      exportedAtMs: Date.now(),
      agentBundle: persistedAgentBundle,
      ...(workspaceSeed ? { workspaceSeed } : {}),
    });

    const handoffMetadataV2: SessionHandoffMetadataV2 = {
      agentBundleTransferPublication,
      ...(workspaceSeed ? { workspaceSeedTransferPublication: {
        transferId: workspaceSeed.transferId,
        sizeBytes: workspaceSeed.files[workspaceSeed.transferId]!.sizeBytes,
        manifestHash: workspaceSeed.files[workspaceSeed.transferId]!.manifestHash,
      } } : {}),
    };

    const status = input.buildStartPendingStatus({
      handoffId: callInput.handoffId,
      sourceStopState: callInput.sourceStopState,
    });

    return {
      targetPath: exported.targetPath,
      endpointCandidates: [],
      nextState: {
        status,
        sourceMachineId: callInput.request.sourceMachineId,
        targetMachineId: callInput.request.targetMachineId,
        handoffMetadataV2,
      },
    };
  } catch (error) {
    if (managedSeedStarted) {
      await input.sourceExportStore.releaseTransferFiles(callInput.handoffId)
        .catch(() => logger.warnLocalFile('[Session handoff] Staged transfer cleanup failed'));
    }
    throw error;
  }
}
