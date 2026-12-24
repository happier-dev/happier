import { randomBytes } from 'node:crypto';
import { MACHINE_ALPN } from '@happier-dev/iroh-native/node';

import { DIRECT_ROUTE_GRANT_TTL_MS } from '@happier-dev/protocol/machines/peer/mediation/directRouteGrantCachePolicyV1';
import { DirectRouteGrantRequestV2Schema, SignedDirectRouteGrantV2Schema } from '@happier-dev/protocol/machines/peer/mediation/directRouteGrantV2';
import { IrohEndpointDescriptorV1Schema } from '@happier-dev/protocol/connectivity/iroh/endpointDescriptorV1';
import { IrohMachineHandshakeV1Schema } from '@happier-dev/protocol/connectivity/iroh/machineHandshakeV1';
import { createEphemeralPeerRouteProofHandleV2 } from '@happier-dev/protocol/machines/peer/mediation/ephemeralPeerRouteProofV2';
import { readMachineIrohEndpointAuthorityV1 } from '@happier-dev/protocol/machines/operationProtocolCapabilitiesV1';

import type {
  FiniteTransferMachineTunnel,
  WorkspaceSyncMachineTunnel,
  WorkspaceSyncMachineTunnelOpen,
  WorkspaceSyncMachineTunnelOpenInput,
} from '@/workspaces/sync/workspaceSyncMachineCarrierStream';
import {
  awaitMachineCarrierControlPlane,
  awaitMachineCarrierTunnelOpen,
  MachineCarrierError,
  machineCarrierUnavailableError,
  machinesUnreachableError,
  verifyMachineCarrierHandshakeV1,
} from './machineCarrier';
import type { DaemonMachineIrohRuntime } from './daemonMachineIrohRuntime';
import type { DirectRouteGrantTrustRoot } from '../mediation/verifyDirectRouteGrant';
import { logger } from '@/ui/logger';

type TargetMachineCarrierSnapshot = Readonly<{
  id: string;
  operationProtocolCapabilities?: unknown;
  operationProtocolCapabilitiesRevision?: unknown;
}>;

async function requireExpectedRemoteEndpoint<T extends Readonly<{
  remoteEndpointId: string;
  close(): Promise<void>;
}>>(tunnel: T, expectedRemoteEndpointId: string): Promise<T> {
  if (tunnel.remoteEndpointId === expectedRemoteEndpointId) return tunnel;
  await tunnel.close().catch(() => undefined);
  throw new MachineCarrierError(
    'transport_identity_mismatch',
    'Authenticated transport endpoint identity does not match the machine handshake.',
  );
}

/** The native dial's own word for "no way there", or the broker's deadline for opening it (`expired_request`). */
const DIAL_UNREACHABLE_CODES: ReadonlySet<unknown> = new Set(['transport_timeout', 'home_unreachable', 'expired_request']);

async function dialMachine<T extends Readonly<{ close(): Promise<void> }>>(
  dial: Promise<T>,
  remote: Readonly<{ relayUrls?: readonly string[] }>,
  signal: AbortSignal | undefined,
): Promise<T> {
  try {
    return await awaitMachineCarrierTunnelOpen(dial, signal);
  } catch (error) {
    if (error instanceof Error && 'code' in error && DIAL_UNREACHABLE_CODES.has(error.code)) throw machinesUnreachableError(remote, error);
    throw error;
  }
}

/**
 * Creates the Lane 08 source-side opener over Lane 06's native tunnel
 * lifecycle. Authentication and descriptor pinning complete before the
 * loopback port is exposed; Mutagen bytes remain in the native tunnel and the
 * Lane 08 controller-owned socket.
 */
export function createWorkspaceMachineCarrierTunnelOpen(input: Readonly<{
  accountId: string;
  localMachineId: string;
  runtime?: DaemonMachineIrohRuntime;
  resolveTrustRoots: () => readonly DirectRouteGrantTrustRoot[];
  resolveVerifiedHomeId: () => Promise<string | undefined>;
  readTargetMachine: (machineId: string, signal?: AbortSignal) => Promise<TargetMachineCarrierSnapshot | null>;
  mintGrant: (request: ReturnType<typeof DirectRouteGrantRequestV2Schema.parse>, signal?: AbortSignal) => Promise<unknown>;
  nowMs?: () => number;
}>): WorkspaceSyncMachineTunnelOpen {
  async function open(
    request: Extract<WorkspaceSyncMachineTunnelOpenInput, { flow: 'file_transfer' }>,
  ): Promise<FiniteTransferMachineTunnel>;
  async function open(
    request: Extract<WorkspaceSyncMachineTunnelOpenInput, { flow: 'workspace_sync' }>,
  ): Promise<WorkspaceSyncMachineTunnel>;
  async function open(
    request: WorkspaceSyncMachineTunnelOpenInput,
  ): Promise<FiniteTransferMachineTunnel | WorkspaceSyncMachineTunnel> {
    const trace = (stage: string): void => {
      if (process.env.HAPPIER_WEB_LATENCY_TRACE !== '1' || request.flow !== 'workspace_sync') return;
      // Emit only canonical correlation ids, never caller content, descriptors,
      // grants, proofs or thrown values. Reuse the existing file-only latency opt-in.
      if (!/^(?:relationship_[0-9a-f]{64}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/iu.test(request.operationId)) return;
      try {
        logger.warnLocalFile('[workspace-sync-carrier-stage]', { operationId: request.operationId, stage });
      } catch { /* Diagnostics cannot change transport admission or its error. */ }
    };
    const runStage = async <T>(stage: string, operation: () => Promise<T>): Promise<T> => {
      trace(`${stage}.begin`);
      try { return await operation(); }
      finally { trace(`${stage}.end`); }
    };
    if (request.sourceMachineId !== input.localMachineId) {
      throw machineCarrierUnavailableError();
    }
    request.signal?.throwIfAborted();
    const runtime = input.runtime;
    const resolveOrdinaryCarrier = async (publicKey: string) => {
      if (!runtime) throw machineCarrierUnavailableError();
      const target = await runStage('target_read', async () => {
        const targetRead = request.signal
          ? input.readTargetMachine(request.targetMachineId, request.signal)
          : input.readTargetMachine(request.targetMachineId);
        return await awaitMachineCarrierControlPlane(targetRead, request.signal);
      });
      const targetEndpoint = readMachineIrohEndpointAuthorityV1({
        capabilities: target?.operationProtocolCapabilities,
        revision: target?.operationProtocolCapabilitiesRevision,
      });
      if (!target || target.id !== request.targetMachineId || !targetEndpoint) {
        throw machineCarrierUnavailableError();
      }
      const grantRequest = DirectRouteGrantRequestV2Schema.parse({
        v: 2,
        kind: 'ephemeral_ed25519',
        ephemeralPublicKeyBase64Url: publicKey,
        machineId: request.targetMachineId,
        flowKind: request.flow === 'file_transfer' ? 'bounded_transfer' : 'machine_rpc',
        routeKind: 'iroh_peer',
        endpointFingerprint: targetEndpoint.endpointId,
        ttlMs: request.flow === 'file_transfer'
          ? DIRECT_ROUTE_GRANT_TTL_MS.finiteTransferCarrier
          : DIRECT_ROUTE_GRANT_TTL_MS.loopbackMachineRpcDefault,
        scope: request.flow === 'file_transfer'
          ? { kind: 'bounded_transfer', mode: 'carrier' }
          : {
              kind: 'machine_rpc',
              rpcScopeId: request.operationId,
              allowedMethods: ['workspace.sync'],
              maxIdleMs: DIRECT_ROUTE_GRANT_TTL_MS.loopbackMachineRpcDefault,
              highRiskSingleUseMethods: ['workspace.sync'],
            },
        iroh: {
          initiator: {
            kind: 'machine',
            machineId: input.localMachineId,
            endpointId: runtime.endpoint.endpointId,
          },
          target: {
            machineId: request.targetMachineId,
            endpointId: targetEndpoint.endpointId,
          },
          operationKind: request.flow === 'file_transfer' ? 'finite_transfer' : 'workspace_sync',
        },
      });
      request.signal?.throwIfAborted();
      const grantEnvelope = await runStage('grant_mint', async () => {
        const grantRequestResult = request.signal
          ? input.mintGrant(grantRequest, request.signal)
          : input.mintGrant(grantRequest);
        return await awaitMachineCarrierControlPlane(grantRequestResult, request.signal);
      });
      const hasGrantEnvelope = typeof grantEnvelope === 'object' && grantEnvelope !== null && 'grant' in grantEnvelope;
      const grant = SignedDirectRouteGrantV2Schema.parse(
        hasGrantEnvelope ? (grantEnvelope as { grant: unknown }).grant : grantEnvelope,
      );
      const serverTargetEndpointRaw = hasGrantEnvelope
        ? (grantEnvelope as { targetEndpoint?: unknown }).targetEndpoint
        : undefined;
      if (serverTargetEndpointRaw !== undefined) {
        const parsedTargetEndpoint = IrohEndpointDescriptorV1Schema.safeParse(serverTargetEndpointRaw);
        if (
          parsedTargetEndpoint.success
          && parsedTargetEndpoint.data.endpointId === grant.payload.iroh?.target.endpointId
        ) {
          return { endpoint: parsedTargetEndpoint.data, grant };
        }
      }
      const current = await runStage('endpoint_revalidation', async () => {
        const currentRead = request.signal
          ? input.readTargetMachine(request.targetMachineId, request.signal)
          : input.readTargetMachine(request.targetMachineId);
        return await awaitMachineCarrierControlPlane(currentRead, request.signal);
      });
      const currentEndpoint = readMachineIrohEndpointAuthorityV1({
        capabilities: current?.operationProtocolCapabilities,
        revision: current?.operationProtocolCapabilitiesRevision,
      });
      if (
        !current || current.id !== request.targetMachineId
        || !currentEndpoint
        || currentEndpoint.endpointId !== grant.payload.iroh?.target.endpointId
      ) {
        throw machineCarrierUnavailableError();
      }
      const { revision: _revision, ...currentDescriptor } = currentEndpoint;
      const endpoint = IrohEndpointDescriptorV1Schema.parse(currentDescriptor);
      return { endpoint, grant };
    };
    const prepareAdmittedFiniteTransfer = request.flow === 'file_transfer' ? request.prepareAdmittedFiniteTransfer : undefined;
    const proofHandle = createEphemeralPeerRouteProofHandleV2({
      randomBytes: (length) => new Uint8Array(randomBytes(length)),
    });
    try {
      const carrier = prepareAdmittedFiniteTransfer
        ? await prepareAdmittedFiniteTransfer(proofHandle.publicKeyBase64Url)
        : await resolveOrdinaryCarrier(proofHandle.publicKeyBase64Url);
      if (!carrier || !runtime) throw machineCarrierUnavailableError();
      if (carrier.grant.payload.machineId !== request.targetMachineId
        || carrier.grant.payload.iroh?.target.endpointId !== carrier.endpoint.endpointId) {
        throw new MachineCarrierError('transport_identity_mismatch', 'The granted endpoint does not match the admitted Machine.');
      }
      const { grant, endpoint } = carrier;
      const accountId = prepareAdmittedFiniteTransfer ? grant.payload.accountId : input.accountId;
      const proof = proofHandle.sign(grant);
      request.signal?.throwIfAborted();
      const handshake = IrohMachineHandshakeV1Schema.parse({
        v: 1,
        accountId,
        initiator: grant.payload.iroh?.initiator,
        target: grant.payload.iroh?.target,
        ...(request.flow === 'file_transfer'
          ? { flow: 'finite_transfer' as const }
          : { flow: 'workspace_sync' as const, operationId: request.operationId }),
        grant,
        proof,
      });
      const verified = verifyMachineCarrierHandshakeV1({
        handshake,
        accountId,
        machineId: input.localMachineId,
        localEndpointId: runtime.endpoint.endpointId,
        role: 'initiator',
        trustRoots: input.resolveTrustRoots(),
        nowMs: (input.nowMs ?? Date.now)(),
      });
      request.signal?.throwIfAborted();
      if (request.flow === 'file_transfer') {
        const homeId = await awaitMachineCarrierControlPlane(input.resolveVerifiedHomeId(), request.signal);
        if (!homeId) throw machineCarrierUnavailableError();
        const tunnel = await requireExpectedRemoteEndpoint(await dialMachine(runtime.openTunnel({
            alpn: MACHINE_ALPN,
            remoteEndpointId: verified.remoteEndpointId,
            flow: 'finite_transfer',
            handshake,
          }, endpoint), endpoint, request.signal), verified.remoteEndpointId);
        return {
          localPort: tunnel.localPort,
          observedPath: tunnel.observedPath,
          finiteAdmission: { homeId, accountId, grantId: grant.payload.grantId },
          ...(tunnel.readFailureDiagnostic ? { readFailureDiagnostic: tunnel.readFailureDiagnostic } : {}),
          close: tunnel.close,
        };
      }
      const tunnel = await runStage('native_tunnel_open', async () => requireExpectedRemoteEndpoint(await dialMachine(runtime.openTunnel({
            alpn: MACHINE_ALPN,
            remoteEndpointId: verified.remoteEndpointId,
            flow: 'workspace_sync',
            operationId: request.operationId,
            handshake,
          }, endpoint), endpoint, request.signal), verified.remoteEndpointId));
      return {
        localPort: tunnel.localPort,
        localCapability: tunnel.localCapability,
        observedPath: tunnel.observedPath,
        close: tunnel.close,
      };
    } finally {
      proofHandle.dispose();
    }
  }
  return open;
}
