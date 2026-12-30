import { randomBytes } from 'node:crypto';
import { IrohNativeOperationError, MACHINE_ALPN, readIrohRelayConfigFromEnv } from '@happier-dev/iroh-native/node';
import { mintFiniteAccountClientTransferHandshake } from '@happier-dev/sync-client';
import type { IrohEndpointDescriptorV1 } from '@happier-dev/protocol';
import { readMachineIrohEndpointAuthorityV1, type MachineIrohEndpointAuthorityV1 } from '@happier-dev/protocol/machines/operationProtocolCapabilitiesV1';
import type { ActionExecuteResult, ActionExecutorContext } from '@happier-dev/protocol/actions';
import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { FilesystemTransferActionId } from '@happier-dev/protocol/actions/filesystemActionFamily';
import { fetchAccountProfile } from '@/api/accountProfile';
import { listCurrentAccountMachines } from '@/api/machine/resolveCurrentAccountMachineTarget';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import type { StoredCredentials } from '@/persistence';
import { fetchServerFeaturesSnapshot, readServerIdentityIdFromFeaturesSnapshot, type CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { createDaemonMachineIrohRuntime } from '@/daemon/peer/iroh/daemonMachineIrohRuntime';
import { awaitMachineCarrierTunnelOpen, machineCarrierUnavailableError } from '@/daemon/peer/iroh/machineCarrier';
import { verifyDirectRouteGrantV2 } from '@/daemon/peer/mediation/verifyDirectRouteGrant';
import type { AdmittedDeploymentArchiveChildForHost } from '@/api/deploymentChildExecutionAuthorization';
import { createExternalActionAuthorizedRequestHeaders, type DeploymentArchiveOriginForHost,
  type ExternalActionMachineRequestSigningKey } from '@/api/externalActionExecutionAuthorization';
import { verifyDeploymentArchiveOriginForHost } from '@/session/transport/rpc/machineRpc';
import { resolveServerProfileHomeIdentityId } from '@/server/serverProfiles';
import { areServerProfileIdentifiersEquivalent } from '@happier-dev/protocol/features/payload/capabilities/serverIdentityCapabilities';
import { createPreparedFilesystemTransferClient } from './preparedFilesystemTransferClient';
import { settleFilesystemTransferCleanup } from './settleFilesystemTransferCleanup';

function filesystemCarrierUnavailableError(
  phase: 'iroh.runtime_start' | 'iroh.tunnel_open',
  native: Readonly<{ nativeErrorCode?: string; nativeErrorReason?: string }>,
) {
  const error = machineCarrierUnavailableError();
  const failureCause = { phase, errorClass: 'Error', errorCode: error.code, httpStatus: null, ...native } satisfies ActionFailureCauseV1;
  return Object.assign(error, { failureCause });
}

/** Captured installed custody for the existing byte driver, never Action input. */
export type DeploymentArchiveTransferAuthorityForHost = Readonly<{
  context: ActionExecutorContext; receiver: AdmittedDeploymentArchiveChildForHost; installationId: string;
  privateKey: ExternalActionMachineRequestSigningKey; archiveOrigin: DeploymentArchiveOriginForHost;
  assertCurrent(): Promise<void>;
}>;

/** Finite CLI ingress: local custody, authenticated Home, and the same native carrier owner. */
export async function createCredentialedFilesystemTransferClient(input: Readonly<{
  credentials: StoredCredentials;
  serverId: string;
  serverIdentityId?: string;
  serverApiUrl: string;
  accountId?: string;
  serverFeaturesSnapshot?: CliServerFeaturesSnapshot;
  executeAction: (actionId: FilesystemTransferActionId | 'daemon.filesystem.copy' | 'action.operations.get', input: unknown, context: ActionExecutorContext) => Promise<ActionExecuteResult>;
  signal?: AbortSignal;
  deploymentArchive?: DeploymentArchiveTransferAuthorityForHost;
}>) {
  const serverIdentityId = input.serverIdentityId ?? await resolveServerProfileHomeIdentityId(input.serverId);
  const held = input.serverFeaturesSnapshot;
  const [accountId, features] = await runWithServerHttpBaseUrl(input, () => Promise.all([
    input.accountId ?? readAccountIdFromToken(input.credentials.token)
      ?? fetchAccountProfile({ token: input.credentials.token, projection: 'self', signal: input.signal }).then(profile => profile.id),
    held?.status === 'ready' && held.provenance === 'authenticated'
      && serverIdentityId && readServerIdentityIdFromFeaturesSnapshot(held) === serverIdentityId
      ? held : fetchServerFeaturesSnapshot({ serverUrl: input.serverApiUrl, token: input.credentials.token, signal: input.signal }),
  ]));
  if (features.status !== 'ready' || features.provenance !== 'authenticated') throw new Error('Authenticated finite transfer trust is unavailable');
  const reportedHomeId = readServerIdentityIdFromFeaturesSnapshot(features);
  if (reportedHomeId && serverIdentityId && reportedHomeId !== serverIdentityId) throw new Error('Authenticated finite transfer trust is unavailable');
  const homeId = reportedHomeId ?? serverIdentityId;
  if (!homeId) throw machineCarrierUnavailableError();
  const trustRoots = features.features.capabilities.machines.peerMediation.grantSigningKeys;
  // The enclosing API also registers Actions that consume this transfer client.
  const { ApiClient } = await import('@/api/api');
  const api = await runWithServerHttpBaseUrl(input, () => ApiClient.create(input.credentials));
  const runtime = await createDaemonMachineIrohRuntime({ happyHomeDir: configuration.happyHomeDir,
    identity: 'ephemeral', relayConfig: readIrohRelayConfigFromEnv(process.env) });
  if (!runtime.available) {
    await settleFilesystemTransferCleanup('daemon.filesystem.copy.cleanup.unavailable_transport', runtime.shutdown);
    throw filesystemCarrierUnavailableError('iroh.runtime_start', {
      nativeErrorReason: runtime.reason,
      ...(runtime.reason === 'startup_failed' && runtime.error instanceof IrohNativeOperationError
        ? { nativeErrorCode: runtime.error.nativeCode } : {}),
    });
  }
  const toEndpointDescriptor = (endpoint: MachineIrohEndpointAuthorityV1): IrohEndpointDescriptorV1 => ({
    endpointId: endpoint.endpointId,
    ...(endpoint.relayUrls ? { relayUrls: [...endpoint.relayUrls] } : {}),
    ...(endpoint.directAddresses ? { directAddresses: [...endpoint.directAddresses] } : {}),
  });
  const openMachineTunnel: Parameters<typeof createPreparedFilesystemTransferClient>[0]['openMachineTunnel'] = request => runWithServerHttpBaseUrl(input, async () => {
      if (request.serverId && !areServerProfileIdentifiersEquivalent(input.serverId, request.serverId,
        identifier => identifier === input.serverId || identifier === serverIdentityId ? serverIdentityId ?? input.serverId : null)) throw new Error('server_scope_mismatch');
      const signal = input.signal && request.signal ? AbortSignal.any([input.signal, request.signal]) : request.signal ?? input.signal;
      const deployment = input.deploymentArchive;
      const assertCurrent = async () => {
        signal?.throwIfAborted();
        await deployment?.assertCurrent();
        signal?.throwIfAborted();
      };
      await assertCurrent();
      const minted = await mintFiniteAccountClientTransferHandshake({ accountId, machineId: request.targetMachineId,
        randomBytes: length => new Uint8Array(randomBytes(length)), signal,
        resolveInitiatorEndpointId: async () => runtime.endpoint.endpointId,
        readTargetEndpoint: async () => {
          if (deployment) {
            await assertCurrent();
            const target = await verifyDeploymentArchiveOriginForHost({ credentials: input.credentials,
              method: RPC_METHODS.DAEMON_FILESYSTEM_DOWNLOAD,
              machineId: request.targetMachineId, serverUrl: input.serverApiUrl, signal,
              externalAction: { context: deployment.context, effectActionId: 'daemon.filesystem.download',
                installationId: deployment.installationId, privateKey: deployment.privateKey,
                deploymentArchive: { origin: deployment.archiveOrigin, receiver: deployment.receiver } } });
            await assertCurrent();
            if (!target.endpoint) return null;
            return toEndpointDescriptor(target.endpoint);
          }
          const [machine] = await listCurrentAccountMachines({ token: input.credentials.token, credentials: input.credentials,
            machineIds: [request.targetMachineId], serverHttpBaseUrl: input.serverApiUrl, ...(signal ? { signal } : {}) });
          if (!machine?.active || machine.revokedAt !== null || machine.replacedByMachineId !== null || (machine.access && machine.access.accessState !== 'ready')) return null;
          const authority = readMachineIrohEndpointAuthorityV1({ capabilities: machine.operationProtocolCapabilities,
            revision: machine.operationProtocolCapabilitiesRevision });
          if (!authority) return null;
          return toEndpointDescriptor(authority);
        },
        requestGrant: async grantRequest => {
          await assertCurrent();
          let authorizationHeaders: Readonly<Record<string, string>> | undefined;
          if (deployment) {
            const authorization = deployment.context.externalActionExecutionAuthorization;
            if (!authorization) throw Object.assign(new Error('action_forbidden'), { code: 'action_forbidden' });
            authorizationHeaders = createExternalActionAuthorizedRequestHeaders({ authorization,
              effectActionId: authorization.binding.actionId, target: authorization.binding.target,
              installationId: deployment.installationId, privateKey: deployment.privateKey,
              deploymentChildExecution: deployment.receiver.execution, deploymentArchiveOrigin: deployment.archiveOrigin,
              method: 'POST', path: '/v1/machines/peer/mediation/route-grants', body: grantRequest });
          }
          const grant = await api.mintPeerMediationRouteGrant(grantRequest,
            { ...(signal ? { signal } : {}), ...(authorizationHeaders ? { authorizationHeaders } : {}) });
          await assertCurrent();
          return grant;
        },
      });
      const handshake = minted.handshake;
      const verified = verifyDirectRouteGrantV2({ grant: handshake.grant, proof: handshake.proof, trustRoots, nowMs: Date.now(),
        expected: { accountId, machineId: request.targetMachineId, flowKind: 'bounded_transfer', routeKind: 'iroh_peer',
          endpointFingerprint: minted.endpoint.endpointId, iroh: { initiator: handshake.initiator, target: handshake.target, operationKind: 'finite_transfer' } } });
      if (!verified.valid) throw new Error(verified.reasonCode);
      await assertCurrent();
      const tunnel = await awaitMachineCarrierTunnelOpen(runtime.openTunnel({ alpn: MACHINE_ALPN, flow: 'finite_transfer',
        remoteEndpointId: minted.endpoint.endpointId, handshake }, minted.endpoint), signal).catch((error: unknown) => {
          signal?.throwIfAborted();
          if (error instanceof IrohNativeOperationError
            && (error.code === 'transport' || error.code === 'transport_timeout' || error.code === 'transport_closed')) {
            throw filesystemCarrierUnavailableError('iroh.tunnel_open', {
              nativeErrorCode: error.nativeCode,
              ...(error.nativeReason ? { nativeErrorReason: error.nativeReason } : {}),
            });
          }
          throw error;
        });
      try {
        await assertCurrent();
      } catch (error) {
        await settleFilesystemTransferCleanup('daemon.filesystem.copy.cleanup.tunnel', tunnel.close);
        throw error;
      }
      if (tunnel.remoteEndpointId !== minted.endpoint.endpointId) {
        await settleFilesystemTransferCleanup('daemon.filesystem.copy.cleanup.tunnel', tunnel.close);
        throw new Error('transport_identity_mismatch');
      }
      return { ...tunnel, finiteAdmission: { homeId, accountId, grantId: handshake.grant.payload.grantId } };
    });
  const client = createPreparedFilesystemTransferClient({ executeAction: input.executeAction, openMachineTunnel });
  return { client, openMachineTunnel, close: runtime.shutdown };
}
