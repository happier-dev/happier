import { isHandoffFiniteExportServerOrigin, type HandoffFiniteExportPrepareV1 } from '@happier-dev/protocol/socketRpc';

import { readCliInstalledActiveAccountKeys } from '@/api/client/accountModeAdmission';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { machineCarrierUnavailableError } from '@/daemon/peer/iroh/machineCarrier';
import type { DirectTransferServerLifecycle } from '@/machines/transfer/directTransferServerLifecycle';
import { createFileTransferPayloadSource } from '@/machines/transfer/transferPayloadSource';
import type { StoredCredentials } from '@/persistence';
import type { createSessionHandoffSourceExportStore } from '@/session/handoff/state/sessionHandoffSourceExportStore';

export async function prepareSessionHandoffFiniteSourceExport(input: Readonly<{
  request: HandoffFiniteExportPrepareV1;
  context?: RpcHandlerContext;
  sourceExportStore: ReturnType<typeof createSessionHandoffSourceExportStore>;
  lifecycle: DirectTransferServerLifecycle;
  credentials?: StoredCredentials;
  readMachineEncryptionMode: () => 'plain' | 'e2ee' | undefined;
  readExpectedReceiverEndpoint: (receiver: HandoffFiniteExportPrepareV1['receiver'], options: Readonly<{
    signal?: AbortSignal;
    activeKeys?: StoredCredentials;
  }>) => Promise<string | null | undefined>;
}>) {
  const { request, context, credentials } = input;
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
    && scope.targetInstallationId === request.receiver.installationId
    && (scope.targetCustodianAccountId === undefined || scope.targetCustodianAccountId === request.receiver.custodianAccountId);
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
  const actingSignIn = credentials && input.readMachineEncryptionMode() === 'e2ee'
    && readAccountIdFromToken(credentials.token) === request.actorAccountId;
  const accountKeys = actingSignIn ? { activeKeys: await readCliInstalledActiveAccountKeys(credentials) } : undefined;
  const requireOwnReceiverProof = accountKeys?.activeKeys !== undefined;
  if (requireOwnReceiverProof && request.receiver.custodianAccountId !== request.actorAccountId) throw refused();
  context?.signal.throwIfAborted();
  const expectedRemoteEndpointId = requireOwnReceiverProof || request.exporter.custodianAccountId === request.receiver.custodianAccountId
    ? await input.readExpectedReceiverEndpoint(request.receiver, { signal: context?.signal, ...accountKeys })
    : undefined;
  if (expectedRemoteEndpointId === null || (requireOwnReceiverProof && expectedRemoteEndpointId === undefined)) {
    throw machineCarrierUnavailableError('target_endpoint_unavailable');
  }
  context?.signal.throwIfAborted();
  const bundle = record.agentBundle;
  const seed = record.workspaceSeed;
  const published = await input.lifecycle.publishTransferWhenReady({
    transferId: bundle.transferId,
    payloadSource: createFileTransferPayloadSource(bundle),
    finiteCarrierGrantId: request.carrierGrantId,
    ...(expectedRemoteEndpointId === undefined ? {} : { expectedRemoteEndpointId }),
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
