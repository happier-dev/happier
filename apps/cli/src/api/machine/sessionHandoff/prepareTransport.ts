import type {
  SessionHandoffPrepareTargetRequest,
} from '@happier-dev/protocol';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { bindTransferEnvelope, selectTransferEnvelopeFormat } from '@happier-dev/transfers';
import { copyFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { withPinnedUnixDirectory, type PinnedUnixDirectoryAccess } from '@/utils/fs/unixPathAccess';
import { materializeWorkspaceSyncSeedExport } from '@/workspaces/sync/workspaceSyncSeedTransfer';
import { materializeWorkspaceExportArtifactsWithScmWorkspace } from '@/scm/workspace/workspaceExportMaterialization';
import { ensureProtectedLocalStateDirectory } from '@/utils/fs/protectedLocalState';
import type { SessionHandoffSourceExportRecord } from '@/session/handoff/state/sessionHandoffSourceExportStore';
import { logger } from '@/ui/logger';
import type { TransferPayloadFileResult } from '@/machines/transfer/transferPayloadFileSink';
import { MACHINE_CARRIER_UNAVAILABLE_CODE } from '@/daemon/peer/iroh/machineCarrier';
import type { FiniteTransferMachineTunnel, WorkspaceSyncMachineTunnelOpenInput } from '@/workspaces/sync/workspaceSyncMachineCarrierStream';
import { createDirectTransferCopy, fetchDirectTransferPayloadViaCarrier, parsePreparedDirectTransferExport } from '@/workspaces/sync/directTransferSeedClient';
import type { prepareAdmittedExternalActionHandoffCarrier } from '@/api/externalActionExecutionAuthorization';

import {
  requestDirectPeerTransferToFile,
} from '../../../machines/transfer/directPeerTransport';
import { createFileTransferPayloadSource, resolveTransferPayloadSizeBytes, resolveTransferPayloadManifestHash } from '../../../machines/transfer/transferPayloadSource';
import {
  buildSessionHandoffAgentBundleTransferId,
  buildSessionHandoffWorkspaceSeedTransferId,
} from '../../../session/handoff/agentBundle/transferPublication';

type HandoffPayloadRequest = Readonly<{
  transferId: string;
  destinationPath: string;
  expectedSizeBytes?: number;
  expectedManifestHash?: string;
  onProgress?: (receivedBytes: number) => Promise<void> | void;
  signal?: AbortSignal;
}>;

export type HandoffPayloadTransport = Readonly<{
  strategy: SessionHandoffPrepareTargetRequest['negotiatedTransportStrategy'];
  requestPayload(request: HandoffPayloadRequest): Promise<TransferPayloadFileResult | void>;
  release(): Promise<void>;
}>;

export function handoffTransportUnavailable(cause?: Readonly<{ stage: string; error: unknown }>): Error {
  return Object.assign(new Error('The handoff transfer is unavailable', cause ? { cause: cause.error } : undefined), {
    code: 'transport_unavailable',
    ...(cause ? { failureCause: projectActionFailureCauseV1(cause.error, `session_handoff.prepare_transport.${cause.stage}`,
      { allowUnknownErrorCode: true }) } : {}),
  });
}

export async function acquireHandoffPayloadTransport(input: Readonly<{
  request: SessionHandoffPrepareTargetRequest;
  transferTimeoutMs?: number;
  signal?: AbortSignal;
  openCarrier(request: Extract<WorkspaceSyncMachineTunnelOpenInput, { flow: 'file_transfer' }>): Promise<FiniteTransferMachineTunnel>;
  prepare(carrierPublicKey: string): ReturnType<typeof prepareAdmittedExternalActionHandoffCarrier>;
}>): Promise<HandoffPayloadTransport> {
  const { request, transferTimeoutMs, signal } = input;
  const format = selectTransferEnvelopeFormat();
  const invalidExport = (message: string) => Object.assign(new Error(message), { code: 'handoff_admission_mismatch' });
  let prepared: ReturnType<typeof parsePreparedDirectTransferExport> | undefined;
  try {
    const tunnel = await input.openCarrier({
      flow: 'file_transfer', sourceMachineId: request.targetMachineId, targetMachineId: request.sourceMachineId,
      ...(signal ? { signal } : {}),
      prepareAdmittedFiniteTransfer: async publicKey => {
        const admission = await input.prepare(publicKey);
        if (admission.kind === 'unavailable') return undefined;
        prepared = parsePreparedDirectTransferExport({
          raw: admission.prepared, expectedTransferId: buildSessionHandoffAgentBundleTransferId(request.handoffId),
          createInvalidError: invalidExport,
        });
        const bundle = request.handoffMetadataV2?.agentBundleTransferPublication;
        if (bundle && (bundle.transferId !== prepared.transferId || bundle.sizeBytes !== prepared.sizeBytes
            || bundle.manifestHash !== prepared.manifestHash)) throw invalidExport('Prepared handoff bundle commitment does not match');
        return admission.carrier;
      },
    });
    const release = async () => {
      try { await tunnel.close(); }
      catch { logger.warn('[session-handoff] Finite transfer carrier cleanup failed'); }
    };
    const exportPublication = prepared;
    if (!exportPublication) {
      await release();
      throw invalidExport('Handoff carrier has no admitted source export');
    }
    const envelope = bindTransferEnvelope(tunnel.finiteAdmission, format);
    if (envelope.format === 'unavailable') {
      await release();
      throw handoffTransportUnavailable({ stage: 'envelope_binding', error: envelope });
    }
    const copy = createDirectTransferCopy({ sourceCandidate: exportPublication.sourceCandidate, issuedTunnel: tunnel,
      localMachineId: request.targetMachineId, sourceMachineId: request.sourceMachineId });
    return {
      strategy: 'direct_peer',
      requestPayload: async ({ onProgress, signal: payloadSignal, ...payload }) => {
        const transferSignal = signal && payloadSignal ? AbortSignal.any([signal, payloadSignal]) : signal ?? payloadSignal;
        try {
          return await fetchDirectTransferPayloadViaCarrier({
            ...payload, prepared: exportPublication, copy,
            requireCommitment: true, createInvalidCommitmentError: invalidExport,
            ...(transferSignal ? { signal: transferSignal } : {}),
            fetchPayloadFile: request => requestDirectPeerTransferToFile({ ...request, envelope,
              ...(transferTimeoutMs === undefined ? {} : { timeoutMs: transferTimeoutMs }),
              ...(onProgress ? { onProgress } : {}),
            }),
          });
        } catch (error) {
          transferSignal?.throwIfAborted();
          const failure = await tunnel.readFailureDiagnostic?.().catch(() => undefined);
          if (failure?.closingStage === 'transport' || failure?.closingStage === 'stream_decision') {
            // The shared seed adapter wraps an untyped root fetch failure for its own caller.
            const original = error instanceof Error && 'code' in error && error.code === 'target_bootstrap_offline'
              ? error.cause ?? error : error;
            throw handoffTransportUnavailable({ stage: failure.closingStage, error: original });
          }
          throw error;
        }
      },
      release,
    };
  } catch (error) {
    signal?.throwIfAborted();
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
    if (code !== MACHINE_CARRIER_UNAVAILABLE_CODE && code !== 'transport' && code !== 'transport_timeout' && code !== 'transport_closed' && code !== 'unavailable') throw error;
    throw handoffTransportUnavailable({ stage: 'carrier_open', error });
  }
}

/** Shared seed materialization below WorkspaceRef admission, carried by handoff's existing transports. */
export async function materializePrepareManagedWorkspaceSeed(params: Readonly<{
  request: SessionHandoffPrepareTargetRequest;
  targetPath: string;
  prepareEntryAccess?: Parameters<typeof materializeWorkspaceExportArtifactsWithScmWorkspace>[0]['prepareEntryAccess'];
  localSourceExport: SessionHandoffSourceExportRecord | null;
  payloadTransport?: HandoffPayloadTransport;
  assertCanContinue(): Promise<void>;
}>): Promise<void> {
  const publication = params.request.handoffMetadataV2?.workspaceSeedTransferPublication;
  const transferId = buildSessionHandoffWorkspaceSeedTransferId(params.request.handoffId);
  if (!publication || publication.transferId !== transferId) throw new Error('Managed handoff workspace seed publication is unavailable');
  const materialize = async (pinnedTargetParent?: PinnedUnixDirectoryAccess) => {
  const targetPath = pinnedTargetParent ? join(pinnedTargetParent.path, basename(params.targetPath)) : params.targetPath;
  const custody = await materializeWorkspaceSyncSeedExport({ operationId: transferId, targetPath,
    requestPayload: async (request) => {
      request.signal.throwIfAborted();
      await params.assertCanContinue();
      const expectedSizeBytes = request.transferId === transferId ? publication.sizeBytes : request.expectedSizeBytes;
      const expectedManifestHash = request.transferId === transferId ? publication.manifestHash : request.expectedManifestHash;
      const files = params.localSourceExport?.workspaceSeed?.files;
      const local = files && Object.hasOwn(files, request.transferId) ? files[request.transferId] : undefined;
      let written: TransferPayloadFileResult | void = undefined;
      if (local) {
        await copyFile(local.filePath, request.destinationPath);
      } else {
        if (!params.payloadTransport) throw handoffTransportUnavailable();
        written = await params.payloadTransport.requestPayload({
          transferId: request.transferId, destinationPath: request.destinationPath, expectedSizeBytes, expectedManifestHash, signal: request.signal,
        });
      }
      const received = createFileTransferPayloadSource({ filePath: request.destinationPath });
      const sizeBytes = written?.sizeBytes ?? await resolveTransferPayloadSizeBytes(received);
      const manifestHash = written?.manifestHash ?? await resolveTransferPayloadManifestHash(received);
      if (request.transferId === transferId && (sizeBytes !== expectedSizeBytes || manifestHash !== expectedManifestHash)) {
        throw new Error('Managed handoff workspace seed integrity mismatch');
      }
      await params.assertCanContinue();
      return { sizeBytes, manifestHash };
    },
    materializeWorkspaceExportArtifacts: async (request) => await materializeWorkspaceExportArtifactsWithScmWorkspace({
      ...request, assertCanContinue: params.assertCanContinue, prepareEntryAccess: params.prepareEntryAccess, pinnedTargetParent,
    }),
  });
  try {
    await params.assertCanContinue();
    await custody.bindPromotedTarget();
    if (pinnedTargetParent) await pinnedTargetParent.chmod(basename(params.targetPath), 0o700);
    else await ensureProtectedLocalStateDirectory(params.targetPath, { authority: 'owned' });
    await custody.commit();
  } catch (error) { await custody.abort(); throw error; }
  };
  if (params.prepareEntryAccess && process.platform === 'linux') {
    await withPinnedUnixDirectory(dirname(params.targetPath), materialize);
  } else await materialize();
}
