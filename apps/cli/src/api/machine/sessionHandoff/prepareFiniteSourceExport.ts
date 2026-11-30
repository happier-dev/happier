import { isHandoffFiniteExportServerOrigin, type HandoffFiniteExportPrepareV1 } from '@happier-dev/protocol/socketRpc';

import type { RpcHandlerContext } from '@/api/rpc/types';
import type { DirectTransferServerLifecycle } from '@/machines/transfer/directTransferServerLifecycle';
import { createFileTransferPayloadSource } from '@/machines/transfer/transferPayloadSource';
import type { createSessionHandoffSourceExportStore } from '@/session/handoff/state/sessionHandoffSourceExportStore';

export async function prepareSessionHandoffFiniteSourceExport(input: Readonly<{
  request: HandoffFiniteExportPrepareV1;
  context?: RpcHandlerContext;
  sourceExportStore: ReturnType<typeof createSessionHandoffSourceExportStore>;
  lifecycle: DirectTransferServerLifecycle;
}>) {
  const { request, context } = input;
  const refused = () => Object.assign(new Error('Handoff export authority does not match'), { code: 'handoff_export_forbidden' });
  const admission = context?.machineAdmission;
  if (!isHandoffFiniteExportServerOrigin(context?.authorization)
      || admission?.actorAccountId !== request.actorAccountId
      || admission.machineId !== request.exporter.machineId
      || admission.installationId !== request.exporter.installationId
      || admission.custodianAccountId !== request.exporter.custodianAccountId) throw refused();

  const record = await input.sourceExportStore.load(request.handoffId);
  const root = record?.acceptedHandoffAuthorization?.binding;
  const scope = root?.handoffAdmission;
  const signedCustodyMatches = request.root && root && scope
    && root.accountId === request.actorAccountId
    && root.custodianAccountId === request.exporter.custodianAccountId
    && root.requestId === request.root.requestId
    && root.requestEnvelopeDigest === request.root.requestEnvelopeDigest
    && scope.sourceInstallationId === request.exporter.installationId
    && scope.targetInstallationId === request.receiver.installationId;
  const ownedCustodyMatches = !request.root && !root
    && request.actorAccountId === request.exporter.custodianAccountId
    && request.actorAccountId === request.receiver.custodianAccountId
    && record?.sourceInstallationId === request.exporter.installationId;
  if (!record?.agentBundle
      || record.sessionId !== request.sessionId
      || record.sourceMachineId !== request.exporter.machineId
      || record.targetMachineId !== request.receiver.machineId
      || !(signedCustodyMatches || ownedCustodyMatches)) throw refused();

  context?.signal.throwIfAborted();
  const bundle = record.agentBundle;
  const seed = record.workspaceSeed;
  const published = await input.lifecycle.publishTransferWhenReady({
    transferId: bundle.transferId,
    payloadSource: createFileTransferPayloadSource(bundle),
    finiteCarrierGrantId: request.carrierGrantId,
    ...(seed ? { onDemandScope: {
      maxResolvedTransfers: Object.keys(seed.files).length,
      allowTransferId: id => Object.hasOwn(seed.files, id),
      resolvePayloadSourceOnOpen: async ({ transferId }) => {
        const file = Object.hasOwn(seed.files, transferId) ? seed.files[transferId] : undefined;
        if (!file) throw refused();
        return createFileTransferPayloadSource(file);
      },
    } } : {}),
  });
  if (context?.signal.aborted) {
    input.lifecycle.clearPublishedTransfer(published.transferId);
    context.signal.throwIfAborted();
  }
  return {
    transferId: published.transferId,
    expiresAt: published.expiresAt,
    endpointCandidates: published.endpointCandidates,
    sizeBytes: bundle.sizeBytes,
    manifestHash: bundle.manifestHash,
  };
}
