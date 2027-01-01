import { CredentialRequestRedirectError, fetchWithCredentialRedirectRefusal } from '@happier-dev/cli-common/homeTarget';
import { runtimeFetchManualResponse } from '@/utils/system/runtimeFetch';
import { DIRECT_ROUTE_GRANT_TTL_MS } from '@happier-dev/protocol/machines/peer/mediation/directRouteGrantCachePolicyV1';
import { DEFAULT_MACHINE_TUNNEL_CAPABILITIES, MachineTunnelCapabilitiesSchema, type MachineTunnelCapabilities } from '@happier-dev/protocol/features/payload/capabilities/machineTunnelCapabilities';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { PEER_MEDIATION_RECEIPTS } from '@happier-dev/protocol/machines/peer/mediation/receipts';
import { PEER_TCP_TUNNEL_BINARY_FRAME_ENCODING_V2 } from '@happier-dev/protocol/machines/peer/mediation/tunnel/encoding';
import { PEER_TCP_TUNNEL_OPEN_PATH, PeerTcpTunnelOpenResponseV1Schema, type PeerTcpTunnelDestinationV1, type PeerTcpTunnelOpenV1 } from '@happier-dev/protocol/machines/peer/mediation/tunnel/v1';
import { PEER_TCP_TUNNEL_OPEN_PATH_V2, type PeerTcpTunnelOpenV2 } from '@happier-dev/protocol/machines/peer/mediation/tunnel/openAuthorizationV2';
import { PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, type PeerTcpTunnelRelayEnvelope } from '@happier-dev/protocol/machines/peer/mediation/tunnel/relay';
import { PeerTcpTunnelRelayAuthorizationV2Schema, type PeerTcpTunnelRelayAuthorizationV2 } from '@happier-dev/protocol/machines/peer/mediation/tunnel/authorizationSchemas';
import { PEER_ROUTE_EPHEMERAL_ML_DSA_65_KIND_V2, SignedDirectRouteGrantV2Schema, type SignedDirectRouteGrantV2 } from '@happier-dev/protocol/machines/peer/mediation/directRouteGrantV2';
import type { EphemeralPeerRouteProofHandleV2, PeerRouteEphemeralProofV2 } from '@happier-dev/protocol/machines/peer/mediation/ephemeralPeerRouteProofV2';
import { createVoiceMediaRelayTunnelId, resolveMachineRpcRelayFallbackDecision, resolveMachineRpcRoutePolicy } from '@happier-dev/protocol/machines/peer/mediation/rpc/routePolicyV1';
import { readMachineLiveStreamRelayCaps } from '@happier-dev/protocol/features/payload/capabilities/machineLiveStreamCapabilities';
import { resolvePeerRouteFeatureId } from '@happier-dev/protocol/machines/peer/mediation/routeFeature';
import { readServerEnabledBit } from '@happier-dev/protocol/features/serverEnabledBit';
import type { PeerLoopbackEndpointCandidateV1 } from '@happier-dev/protocol/machines/peer/mediation/loopbackEndpointV1';
import { createSpeechTranscriptionApplicationAuthorityDigestV1, type VoiceMediaApplicationAuthorityV1 } from '@happier-dev/protocol/machines/peer/mediation/voiceMediaV1';
import { resolveEffectivePeerDirectRoutePolicy } from '@happier-dev/peer-mediation';

import { TokenStorage, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { getReadyServerFeatures } from '@/sync/api/capabilities/getReadyServerFeatures';
import { apiSocket } from '@/sync/api/session/apiSocket';
import { resolveRuntimeFeatureDecision } from '@/sync/domains/features/featureDecisionInputs';
import type { PeerLoopbackRouteAvailabilityResult } from '@/sync/domains/machines/peer/mediation/loopback/routeAvailability';
import { openPeerTcpTunnel, type PeerTcpTunnelClientStream } from '@/sync/domains/machines/peer/mediation/tunnel/client';
import {
  readEndpointFromMachineState,
  resolveTargetServer,
  type TargetServer,
} from '@/sync/domains/machines/peer/mediation/stream/productionRouteHttp';
import { requestPeerMediationServerJsonForCredential } from '@/sync/domains/machines/peer/mediation/peerMediationServerRequest';

/** Grants travel through the shared credential-scoped Home request owner (including its carrier). */
const PEER_ROUTE_GRANTS_PATH = '/v1/machines/peer/mediation/route-grants';
import { storage } from '@/sync/domains/state/storage';
import { readPeerEndpointForServerScope } from '@/sync/domains/machines/peer/mediation/readPeerEndpointForServerScope';
import { resolvePeerMediationDirectPreferencesForScope } from '@/sync/domains/settings/peerMediationPreferences';
import { parseToken } from '@/utils/auth/parseToken';
import { createServerScopedRelaySocket } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedRelaySocket';
import { captureActiveServerAccountScopeCurrentness } from '@/sync/domains/scope/activeServerAccountScope';

import { createDaemonSpeechStreamCarrierAdapter } from './DaemonSpeechStreamCarrier';
import { createDaemonSpeechStreamTunnelTransport, type DaemonSpeechStreamControlTransport } from './DaemonSpeechStreamTunnelTransport';
import { daemonSpeechStreamDiagnostics } from './daemonSpeechStreamDiagnostics';
import { readDaemonSpeechStreamQaRouteRequirement } from './daemonSpeechStreamQaRouteRequirement';
import type {
  DaemonVoiceInferenceStreamingSttTransportFactoryInput,
  DaemonVoiceInferenceStreamingSttTransportSelection,
} from './DaemonVoiceInferenceClient';
import type { DaemonSpeechStreamTransport } from './DaemonSpeechStreamSender';

// The server mints voice-media route grants behind these same bits (`resolvePeerRouteFeatureId`
// is the single owner), so attempting a route this client is allowed to use is exactly the set
// the server will authorize.
const VOICE_MEDIA_DIRECT_ROUTE_FEATURE_ID = resolvePeerRouteFeatureId({
  flowKind: 'voice_media',
  routeKind: 'loopback_direct',
});
const VOICE_MEDIA_SERVER_RELAY_FEATURE_ID = resolvePeerRouteFeatureId({
  flowKind: 'voice_media',
  routeKind: 'server_relay',
});


type OperationResult<T> =
  | Readonly<{ ok: true; value: T }>
  | Readonly<{ ok: false; reasonCode: string }>;

type PreparedDirectTunnelRoute = Readonly<{
  version: 2;
  endpoint: PeerLoopbackEndpointCandidateV1;
  grant: SignedDirectRouteGrantV2;
  proof: PeerRouteEphemeralProofV2;
  availability: Extract<PeerLoopbackRouteAvailabilityResult, { kind: 'selected' }>;
}>;

type TunnelAttemptParams = Readonly<{
  input: ProductionVoiceMediaTunnelInput;
  server: TargetServer;
  destination: PeerTcpTunnelDestinationV1;
  tunnelId: string;
}>;

export type ProductionVoiceMediaTunnelInput = Readonly<{
  machineTarget: DaemonVoiceInferenceStreamingSttTransportFactoryInput['machineTarget'];
  requestId: string;
  authority: VoiceMediaApplicationAuthorityV1;
  signal: AbortSignal | null;
  requiredRouteKind?: 'server_relay';
}>;

export type OpenedProductionVoiceMediaTunnel = Readonly<{
  stream: PeerTcpTunnelClientStream;
  maxFrameBytes?: number;
  routeKind: 'loopback_direct' | 'server_relay';
  tunnelId: string;
  machineId: string;
  close(): Promise<void>;
  waitForRelayReconnect?: (signal: AbortSignal) => Promise<boolean>;
}>;

function resolveEndpointPath(endpointUrl: string, path: string): string {
  const parsed = new URL(endpointUrl);
  parsed.pathname = path;
  parsed.search = '';
  parsed.hash = '';
  return parsed.toString();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readRecordValue(record: Record<string, unknown>, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;
}

function readDaemonHttpPort(input: Readonly<{
  serverId: string;
  machineId: string;
}>): number | null {
  const rawPort = readPeerEndpointForServerScope({
    state: storage.getState(),
    ...input,
    select: (machine) => machine.daemonState?.httpPort,
  });
  const port = typeof rawPort === 'number'
    ? rawPort
    : typeof rawPort === 'string' && rawPort.trim().length > 0
      ? Number(rawPort)
      : Number.NaN;
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return null;
  return port;
}

function readTunnelCapabilities(serverFeatures: unknown): MachineTunnelCapabilities {
  const featuresRecord = isRecord(serverFeatures) ? serverFeatures : null;
  const capabilities = isRecord(featuresRecord?.capabilities) ? featuresRecord.capabilities : null;
  const machines = isRecord(capabilities?.machines) ? capabilities.machines : null;
  const tunnel = isRecord(machines?.tunnel) ? machines.tunnel : null;
  const parsed = MachineTunnelCapabilitiesSchema.safeParse(tunnel);
  return parsed.success ? parsed.data : DEFAULT_MACHINE_TUNNEL_CAPABILITIES;
}

async function fetchJson(params: Readonly<{
  url: string;
  init: RequestInit;
  signal?: AbortSignal | null;
}>): Promise<Readonly<{ ok: boolean; status: number; body: unknown }>> {
  const response = await fetchWithCredentialRedirectRefusal(params.url, {
    ...params.init,
    ...(params.signal ? { signal: params.signal } : {}),
  }, runtimeFetchManualResponse);
  return {
    ok: response.ok,
    status: response.status,
    body: await response.json().catch(() => null),
  };
}


async function requestTcpTunnelRouteGrantV2(input: Readonly<{
  server: TargetServer;
  credentials: AuthCredentials;
  machineId: string;
  tunnelId: string;
  authority: VoiceMediaApplicationAuthorityV1;
  endpointFingerprint: string;
  ephemeralPublicKeyBase64Url: string;
  signal?: AbortSignal | null;
}>): Promise<OperationResult<SignedDirectRouteGrantV2>> {
  try {
    const response = await requestPeerMediationServerJsonForCredential({
      serverId: input.server.serverId,
      token: input.credentials.token,
      path: PEER_ROUTE_GRANTS_PATH,
      init: {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        ...(input.signal ? { signal: input.signal } : {}),
        body: JSON.stringify({
          v: 2,
          kind: PEER_ROUTE_EPHEMERAL_ML_DSA_65_KIND_V2,
          ephemeralPublicKeyBase64Url: input.ephemeralPublicKeyBase64Url,
          machineId: input.machineId,
          flowKind: 'voice_media',
          routeKind: 'loopback_direct',
          endpointFingerprint: input.endpointFingerprint,
          ttlMs: DIRECT_ROUTE_GRANT_TTL_MS.directLiveStream,
          scope: {
            kind: 'voice_media', tunnelId: input.tunnelId,
            applicationKind: input.authority.applicationKind,
            applicationAttemptId: input.authority.applicationAttemptId,
            applicationAuthorityDigest: input.authority.applicationAuthorityDigest,
          },
        }),
      },
    });
    if (!response.ok) return { ok: false, reasonCode: 'grant_missing' };
    const body = response.body as { ok?: unknown; reasonCode?: unknown; grant?: unknown } | null;
    if (body?.ok !== true) return { ok: false, reasonCode: typeof body?.reasonCode === 'string' ? body.reasonCode : 'grant_missing' };
    const parsed = SignedDirectRouteGrantV2Schema.safeParse(body.grant);
    return parsed.success ? { ok: true, value: parsed.data } : { ok: false, reasonCode: 'grant_invalid' };
  } catch (error) {
    if (error instanceof CredentialRequestRedirectError) throw error;
    return { ok: false, reasonCode: 'grant_missing' };
  }
}

async function requestTcpTunnelRelayAuthorization(input: Readonly<{
  server: TargetServer;
  credentials: AuthCredentials;
  machineId: string;
  tunnelId: string;
  authority: VoiceMediaApplicationAuthorityV1;
  relaySocketId: string;
  destination: PeerTcpTunnelDestinationV1;
  maxDurationMs?: number;
  maxTotalBytes?: number;
  signal?: AbortSignal | null;
}>): Promise<OperationResult<PeerTcpTunnelRelayAuthorizationV2>> {
  try {
    const response = await requestPeerMediationServerJsonForCredential({
      serverId: input.server.serverId,
      token: input.credentials.token,
      path: PEER_ROUTE_GRANTS_PATH,
      init: {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        ...(input.signal ? { signal: input.signal } : {}),
        body: JSON.stringify({
          v: 2,
          machineId: input.machineId,
          flowKind: 'voice_media',
          routeKind: 'server_relay',
          ttlMs: DIRECT_ROUTE_GRANT_TTL_MS.serverRelayedLiveStream,
          destination: input.destination,
          relaySocketId: input.relaySocketId,
          scope: {
            kind: 'voice_media',
            tunnelId: input.tunnelId,
            applicationKind: input.authority.applicationKind,
            applicationAttemptId: input.authority.applicationAttemptId,
            applicationAuthorityDigest: input.authority.applicationAuthorityDigest,
            ...(input.maxDurationMs !== undefined ? { maxDurationMs: input.maxDurationMs } : {}),
            ...(input.maxTotalBytes !== undefined ? { maxTotalBytes: input.maxTotalBytes } : {}),
          },
        }),
      },
    });
    if (!response.ok) return { ok: false, reasonCode: 'grant_missing' };
    const body = response.body as { ok?: unknown; reasonCode?: unknown; relayAuthorization?: unknown } | null;
    if (body?.ok !== true) {
      return {
        ok: false,
        reasonCode: typeof body?.reasonCode === 'string' ? body.reasonCode : 'grant_missing',
      };
    }
    const parsed = PeerTcpTunnelRelayAuthorizationV2Schema.safeParse(body.relayAuthorization);
    return parsed.success ? { ok: true, value: parsed.data } : { ok: false, reasonCode: 'grant_invalid' };
  } catch (error) {
    if (error instanceof CredentialRequestRedirectError) throw error;
    return { ok: false, reasonCode: 'grant_missing' };
  }
}


async function postTcpTunnelOpen(input: Readonly<{
  endpoint: PeerLoopbackEndpointCandidateV1;
  open: PeerTcpTunnelOpenV1 | PeerTcpTunnelOpenV2;
  signal?: AbortSignal | null;
}>) {
  const response = await fetchJson({
    url: resolveEndpointPath(input.endpoint.url, input.open.v === 2 ? PEER_TCP_TUNNEL_OPEN_PATH_V2 : PEER_TCP_TUNNEL_OPEN_PATH),
    signal: input.signal,
    init: {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input.open),
    },
  });
  if (!response.ok) {
    throw new Error('daemon_voice_inference_tcp_tunnel_open_failed');
  }
  return PeerTcpTunnelOpenResponseV1Schema.parse(response.body);
}


async function prepareDirectTunnelRouteV2(params: TunnelAttemptParams & Readonly<{
  credentials: AuthCredentials;
  endpoint: PeerLoopbackEndpointCandidateV1;
}>): Promise<PreparedDirectTunnelRoute | null> {
  let proofHandle: EphemeralPeerRouteProofHandleV2 | undefined;
  try {
    const { createEphemeralPeerRouteProofHandleV2 } = await import('@happier-dev/protocol/machines/peer/mediation/ephemeralPeerRouteProofSignature');
    proofHandle = createEphemeralPeerRouteProofHandleV2({ randomBytes: getRandomBytes });
    const grant = await requestTcpTunnelRouteGrantV2({
      server: params.server,
      credentials: params.credentials,
      machineId: params.input.machineTarget.machineId,
      tunnelId: params.tunnelId,
      authority: params.input.authority,
      endpointFingerprint: params.endpoint.endpointFingerprint,
      ephemeralPublicKeyBase64Url: proofHandle.publicKeyBase64Url,
      signal: params.input.signal,
    });
    if (!grant.ok) return null;
    const proof = proofHandle.sign(grant.value);
    return {
      version: 2,
      endpoint: params.endpoint,
      grant: grant.value,
      proof,
      availability: {
        kind: 'selected',
        receipt: PEER_MEDIATION_RECEIPTS.routeSelected,
        routeKind: 'loopback_direct',
        flowKind: 'voice_media',
        endpointFingerprint: params.endpoint.endpointFingerprint,
      },
    };
  } catch (error) {
    if (error instanceof CredentialRequestRedirectError) throw error;
    return null;
  } finally {
    proofHandle?.dispose();
  }
}

function createBinaryOpenBase(input: Readonly<{
  tunnelId: string;
  machineId: string;
  routeKind: 'loopback_direct' | 'server_relay';
  destination: PeerTcpTunnelDestinationV1;
}>): PeerTcpTunnelOpenV1 {
  return {
    v: 1,
    kind: 'open',
    tunnelId: input.tunnelId,
    targetMachineId: input.machineId,
    routeKind: input.routeKind,
    destination: input.destination,
    supportedEncodings: [PEER_TCP_TUNNEL_BINARY_FRAME_ENCODING_V2],
    selectedEncoding: PEER_TCP_TUNNEL_BINARY_FRAME_ENCODING_V2,
  };
}

function createSelection(input: Readonly<{
  stream: PeerTcpTunnelClientStream;
  maxFrameBytes?: number;
  routeKind: 'loopback_direct' | 'server_relay';
  tunnelId: string;
  machineId: string;
  compatibilityTransport: DaemonSpeechStreamTransport & DaemonSpeechStreamControlTransport;
  cleanup?: () => Promise<void> | void;
  callSignal?: AbortSignal;
  waitForRelayReconnect?: (signal: AbortSignal) => Promise<boolean>;
}>): DaemonVoiceInferenceStreamingSttTransportSelection {
  const receipt = daemonSpeechStreamDiagnostics.beginBinaryTunnelReceipt({
    routeKind: input.routeKind,
    frameEncoding: PEER_TCP_TUNNEL_BINARY_FRAME_ENCODING_V2,
    carrierKind: 'binary_tunnel_frame_v2',
  });
  let localTransportClosePromise: Promise<void> | null = null;
  const closeCall = () => { void recordLocalTransportClose(); };
  const recordLocalTransportClose = (): Promise<void> => {
    input.callSignal?.removeEventListener('abort', closeCall);
    localTransportClosePromise ??= Promise.resolve()
      .then(async () => {
        if (input.cleanup) {
          await input.cleanup();
          return;
        }
        await input.stream.close();
      })
      .then(
        () => {
          receipt.recordLocalTransportClose('closed');
        },
        () => {
          receipt.recordLocalTransportClose('close_failed');
        },
      );
    return localTransportClosePromise;
  };
  const createStreamTransport = (controlTransport: DaemonSpeechStreamTransport & DaemonSpeechStreamControlTransport): DaemonSpeechStreamTransport => {
    let cancelled = false;
    const tunnelTransport = createDaemonSpeechStreamTunnelTransport({
      tunnelId: input.tunnelId,
      maxFrameBytes: input.maxFrameBytes,
      stream: input.stream,
      controlTransport,
      onRelayAuthenticatedEvidence: receipt.recordRelayEvidence,
      onRelayEncryptionFailure: receipt.recordRelayEncryptionFailure,
      waitForRelayReconnect: input.waitForRelayReconnect,
    });
    return {
      maxPcm16ChunkBytes: tunnelTransport.maxPcm16ChunkBytes,
      measureInFlightChunkBytes: tunnelTransport.measureInFlightChunkBytes,
      start: async (payload) => {
        let response: Awaited<ReturnType<typeof tunnelTransport.start>>;
        try {
          response = await tunnelTransport.start(payload);
        } catch (error) {
          // A start that never produced a stream leaves this tunnel unusable.
          // Close it before surfacing the original failure so the caller's
          // fresh selection opens a new tunnel instead of leaking this one.
          await recordLocalTransportClose();
          throw error;
        }
        if (!response.ok) {
          await recordLocalTransportClose();
          return response;
        }
        receipt.recordStreamIdentity({
          machineId: input.machineId,
          packId: payload.packId ?? null,
          streamId: response.streamId,
          generation: response.generation,
        });
        return response;
      },
      chunk: async (payload) => {
        try {
          const response = await tunnelTransport.chunk(payload);
          if (!response.ok && !cancelled) await recordLocalTransportClose();
          return response;
        } catch (error) {
          if (!cancelled) await recordLocalTransportClose();
          throw error;
        }
      },
      finish: async (payload) => {
        let result: 'ok' | 'error' = 'error';
        try {
          const response = await tunnelTransport.finish(payload);
          result = response.ok ? 'ok' : 'error';
          return response;
        } finally {
          receipt.recordOperationResult('finish', result);
          if (!input.callSignal || result === 'error') await recordLocalTransportClose();
        }
      },
      cancel: async (payload) => {
        // A cancelled utterance can still receive an in-flight PCM failure.
        // That reply no longer owns the tunnel retained by the next utterance.
        cancelled = true;
        let result: 'ok' | 'error' = 'error';
        try {
          const response = await tunnelTransport.cancel(payload);
          result = response.ok ? 'ok' : 'error';
          return response;
        } finally {
          receipt.recordOperationResult('cancel', result);
          if (!input.callSignal || result === 'error') await recordLocalTransportClose();
        }
      },
    };
  };
  if (input.callSignal?.aborted) closeCall();
  else input.callSignal?.addEventListener('abort', closeCall, { once: true });
  return {
    carrierAdapter: createDaemonSpeechStreamCarrierAdapter({
      routeKind: input.routeKind,
      binaryCapable: true,
    }),
    transport: createStreamTransport(input.compatibilityTransport),
    createStreamTransport,
    close: recordLocalTransportClose,
    get closed() { return localTransportClosePromise !== null || input.stream.relaySocketLost === true; },
  };
}

// Only a failed network open withdraws this endpoint. Auth/protocol refusals remain
// per-attempt results; a new advertised endpoint or explicit retry restores direct.
const failedDirectEndpointByMachine = new Map<string, string>();

export function resetProductionVoiceMediaDirectRouteFailures(): void {
  failedDirectEndpointByMachine.clear();
}

async function tryOpenDirectTunnel(
  params: TunnelAttemptParams & Readonly<{
    direct: PreparedDirectTunnelRoute;
  }>,
): Promise<OpenedProductionVoiceMediaTunnel | null> {
  const directDecision = await resolveRuntimeFeatureDecision({
    featureId: VOICE_MEDIA_DIRECT_ROUTE_FEATURE_ID,
    serverId: params.server.serverId,
    signal: params.input.signal ?? undefined,
  }).catch(() => null);
  const open: PeerTcpTunnelOpenV2 = {
        v: 2,
        kind: 'open',
        tunnelId: params.tunnelId,
        targetMachineId: params.input.machineTarget.machineId,
        routeKind: 'loopback_direct',
        destination: params.destination,
        grant: params.direct.grant,
        proof: params.direct.proof,
        supportedEncodings: [PEER_TCP_TUNNEL_BINARY_FRAME_ENCODING_V2],
        selectedEncoding: PEER_TCP_TUNNEL_BINARY_FRAME_ENCODING_V2,
      };
  const result = await openPeerTcpTunnel({
    open,
    flowKind: 'voice_media',
    directPeerDecision: directDecision,
    serverRoutedDecision: null,
    resolveLoopback: async () => params.direct.availability,
    postOpen: async ({ open: selectedOpen }) => {
      try {
        return await postTcpTunnelOpen({ endpoint: params.direct.endpoint,
          open: selectedOpen, signal: params.input.signal });
      } catch (error) {
        if (error instanceof TypeError && !params.input.signal?.aborted) {
          failedDirectEndpointByMachine.set(
            JSON.stringify([params.server.serverId, params.input.machineTarget.machineId]),
            params.direct.endpoint.url,
          );
        }
        throw error;
      }
    },
    loopbackEndpointUrl: params.direct.endpoint.url,
    signal: params.input.signal,
  }).catch((error: unknown) => {
    if (error instanceof CredentialRequestRedirectError) throw error;
    return null;
  });
  if (!result?.ok) return null;
  if (result.response.encoding !== PEER_TCP_TUNNEL_BINARY_FRAME_ENCODING_V2) {
    await Promise.resolve(result.stream.close()).catch(() => {});
    return null;
  }
  return {
    stream: result.stream,
    // This Voice call requests only the direct route; iroh belongs to tcp_tunnel.
    maxFrameBytes: result.response.maxFrameBytes,
    routeKind: 'loopback_direct',
    tunnelId: params.tunnelId,
    machineId: params.input.machineTarget.machineId,
    async close() {
      await result.stream.close();
    },
  };
}

async function tryOpenServerRelayTunnel(
  params: TunnelAttemptParams & Readonly<{
    credentials: AuthCredentials;
    caps: MachineTunnelCapabilities;
    serverFeatures: Parameters<typeof readMachineLiveStreamRelayCaps>[0];
  }>,
): Promise<OpenedProductionVoiceMediaTunnel | null> {
  if (!params.caps.serverRouted.supportedEncodings.includes(PEER_TCP_TUNNEL_BINARY_FRAME_ENCODING_V2)) {
    return null;
  }
  if (
    params.serverFeatures?.capabilities.machines.peerMediation
      ?.tcpTunnelRelayAuthorizationMintVersions?.includes(2) !== true
  ) {
    return null;
  }
  const serverRoutedDecision = await resolveRuntimeFeatureDecision({
    featureId: VOICE_MEDIA_SERVER_RELAY_FEATURE_ID,
    serverId: params.server.serverId,
    signal: params.input.signal ?? undefined,
  }).catch(() => null);
  const voiceRelayCaps = readMachineLiveStreamRelayCaps(params.serverFeatures);
  const voiceRelayPolicy = resolveMachineRpcRoutePolicy(RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_STREAM_CHUNK);
  const voiceRelayDecision = resolveMachineRpcRelayFallbackDecision({
    policy: voiceRelayPolicy,
    deploymentKind: 'shared_server',
    relayEnabled: serverRoutedDecision?.state === 'enabled',
    caps: voiceRelayCaps ?? undefined,
  });
  if (!voiceRelayDecision.ok) return null;

  // Voice media opens on the applied Home. A fresh attempt can borrow that
  // Account's new socket, while Account retirement ends recovery.
  const accountScope = captureActiveServerAccountScopeCurrentness();
  const relaySocket = await createServerScopedRelaySocket<PeerTcpTunnelRelayEnvelope>({
    machineId: params.input.machineTarget.machineId,
    serverId: params.server.serverId,
    signal: params.input.signal ?? undefined,
    missingScopeUserProfileErrorMessage: 'Active account profile id is unavailable for daemon speech tunnel relay',
    createActiveTransport: {
      send: (payload) => {
        apiSocket.send(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, payload);
      },
      on: (listener) => apiSocket.onMessage(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, listener),
    },
    getActiveSocketId: () => apiSocket.getSocketId(),
    onActiveSocketIdChange: listener => apiSocket.onStatusChange(listener),
    createScopedTransport: (socket) => ({
      send: (payload) => {
        socket.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, payload);
      },
      on: (listener) => {
        socket.on(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, listener);
        return () => {
          socket.off(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, listener);
        };
      },
    }),
  }).catch(() => null);
  const relaySocketId = relaySocket?.socketId;
  if (!relaySocket || !relaySocketId) {
    relaySocket?.disconnect();
    return null;
  }

  const relayAuthorization = await requestTcpTunnelRelayAuthorization({
    server: params.server,
    credentials: params.credentials,
    machineId: params.input.machineTarget.machineId,
    tunnelId: params.tunnelId,
    authority: params.input.authority,
    relaySocketId,
    destination: params.destination,
    maxDurationMs: voiceRelayDecision.caps.maxDurationMs,
    maxTotalBytes: voiceRelayDecision.caps.maxTotalBytes,
    // Grant preparation belongs to the captured Voice attempt. A separate
    // phase timer can discard valid admission before that attempt ends.
    signal: params.input.signal,
  }).catch((error: unknown) => {
    relaySocket.disconnect();
    throw error;
  });
  if (!relayAuthorization.ok) {
    relaySocket.disconnect();
    return null;
  }
  const relayAuthority = relayAuthorization.value.payload;
  if (
    relayAuthority.flowKind !== 'voice_media'
    || relayAuthority.applicationKind !== params.input.authority.applicationKind
    || relayAuthority.applicationAttemptId !== params.input.authority.applicationAttemptId
    || relayAuthority.applicationAuthorityDigest
      !== params.input.authority.applicationAuthorityDigest
  ) {
    relaySocket.disconnect();
    return null;
  }

  const open: PeerTcpTunnelOpenV1 = {
    ...createBinaryOpenBase({
      tunnelId: params.tunnelId,
      machineId: params.input.machineTarget.machineId,
      routeKind: 'server_relay',
      destination: params.destination,
    }),
    relayAuthorization: relayAuthorization.value,
  };
  const result = await openPeerTcpTunnel({
    open,
    flowKind: 'voice_media',
    directPeerDecision: null,
    serverRoutedDecision,
    resolveLoopback: async () => ({
      kind: 'fallback',
      receipt: PEER_MEDIATION_RECEIPTS.routeFallback,
      reasonCode: 'direct_route_skipped',
    }),
    postOpen: async () => {
      throw new Error('server_relay_does_not_post_direct_open');
    },
    serverRelayScopeUserId: relaySocket.scopeUserId,
    serverRelaySocket: {
      socketId: relaySocketId,
      socketLifecycle: {
        getSocketId: () => relaySocket.socketId ?? '',
        onSocketIdChange: relaySocket.onSocketIdChange,
      },
      send: (_event, envelope) => {
        relaySocket.sendEnvelope(envelope);
      },
      onEnvelope: relaySocket.onEnvelope,
    },
    signal: params.input.signal,
  }).catch(() => null);
  if (!result?.ok) {
    relaySocket.disconnect();
    return null;
  }
  if (result.response.encoding !== PEER_TCP_TUNNEL_BINARY_FRAME_ENCODING_V2) {
    await Promise.resolve(result.stream.close()).catch(() => {});
    relaySocket.disconnect();
    return null;
  }
  return {
    stream: result.stream,
    routeKind: 'server_relay',
    maxFrameBytes: Math.min(result.response.maxFrameBytes, relayAuthority.maxFrameBytes),
    tunnelId: params.tunnelId,
    machineId: params.input.machineTarget.machineId,
    async waitForRelayReconnect(signal) {
      if (signal.aborted || !accountScope.isCurrent()) return false;
      let unsubscribe = () => {};
      let release = () => {};
      let onAbort = () => {};
      try {
        return await new Promise<boolean>(resolve => {
          onAbort = () => resolve(false);
          signal.addEventListener('abort', onAbort, { once: true });
          const retirement = accountScope.onRetire(onAbort);
          release = () => retirement.dispose();
          unsubscribe = apiSocket.onStatusChange(status => {
            if (status === 'connected' && apiSocket.getSocketId()) {
              resolve(accountScope.isCurrent());
            }
          });
        });
      } finally {
        unsubscribe();
        release();
        signal.removeEventListener('abort', onAbort);
      }
    },
    async close() {
      try {
        await result.stream.close();
      } finally {
        await relaySocket.disconnect();
      }
    },
  };
}

export async function openProductionVoiceMediaTunnel(
  input: ProductionVoiceMediaTunnelInput,
): Promise<OpenedProductionVoiceMediaTunnel | null> {
  if (input.signal?.aborted) return null;

  const server = resolveTargetServer(null);
  if (!server) return null;

  const [serverFeatures, credentials] = await Promise.all([
    getReadyServerFeatures({
      serverId: server.serverId,
      signal: input.signal ?? undefined,
    }).catch(() => null),
    TokenStorage.getCredentialsForServerUrl(server.serverUrl, {
      serverId: server.serverId,
    }).catch(() => null),
  ]);
  if (!credentials) return null;

  const caps = readTunnelCapabilities(serverFeatures);
  const directPeerEnabled = serverFeatures
    ? readServerEnabledBit(serverFeatures, VOICE_MEDIA_DIRECT_ROUTE_FEATURE_ID) === true
    : false;
  let accountId: string;
  try { accountId = parseToken(credentials.token); } catch { return null; }
  const directPolicy = resolveEffectivePeerDirectRoutePolicy({
    flowKind: 'voice_media', routeKind: 'loopback_direct',
    serverGateEnabled: directPeerEnabled, daemonPolicy: null,
    ...resolvePeerMediationDirectPreferencesForScope({
      scope: { serverId: server.serverId, accountId },
      machineId: input.machineTarget.machineId,
      flowKind: 'tcp_tunnel',
    }),
    productDefaultPreference: 'enabled', grant: { status: 'valid' },
  });
  const shouldAttemptDirect = directPolicy.allowed && input.requiredRouteKind !== 'server_relay';

  const port = readDaemonHttpPort({
    serverId: server.serverId,
    machineId: input.machineTarget.machineId,
  });
  if (!port) {
    return null;
  }

  const destination: PeerTcpTunnelDestinationV1 = {
    host: '127.0.0.1',
    port,
  };
  const tunnelId = createVoiceMediaRelayTunnelId({
    machineId: input.machineTarget.machineId,
    requestId: input.requestId,
  });
  if (shouldAttemptDirect) {
      const endpoint = readEndpointFromMachineState({
        serverId: server.serverId,
        machineId: input.machineTarget.machineId,
      });
      const failureKey = JSON.stringify([server.serverId, input.machineTarget.machineId]);
      if (failedDirectEndpointByMachine.get(failureKey) !== endpoint?.url) {
        failedDirectEndpointByMachine.delete(failureKey);
      }
      const direct = endpoint && failedDirectEndpointByMachine.get(failureKey) !== endpoint.url
        ? await prepareDirectTunnelRouteV2({
          input,
          server,
          credentials,
          endpoint,
          destination,
          tunnelId,
        })
        : null;
      const selection = direct ? await tryOpenDirectTunnel({
        input,
        server,
        destination,
        tunnelId,
        direct,
      }) : null;
      if (selection) return selection;
  }

  if (input.signal?.aborted) return null;
  const relaySelection = await tryOpenServerRelayTunnel({
      input,
      server,
      destination,
      tunnelId,
      credentials,
      caps,
      serverFeatures,
    });
  if (relaySelection) return relaySelection;
  return null;
}

export async function createProductionDaemonSpeechStreamingSttTransport(
  input: DaemonVoiceInferenceStreamingSttTransportFactoryInput,
): Promise<DaemonVoiceInferenceStreamingSttTransportSelection | null> {
  const requiredRouteKind = readDaemonSpeechStreamQaRouteRequirement(input.sessionId);
  const opened = await openProductionVoiceMediaTunnel({
    machineTarget: input.machineTarget,
    requestId: input.requestId,
    signal: input.signal,
    ...(requiredRouteKind ? { requiredRouteKind } : {}),
    authority: {
      v: 1,
      applicationKind: 'speech_transcription',
      applicationAttemptId: input.requestId,
      applicationAuthorityDigest:
        createSpeechTranscriptionApplicationAuthorityDigestV1(input.requestId),
    },
  });
  if (!opened) {
    if (requiredRouteKind === 'server_relay') {
      throw new Error('voice_qa_required_server_relay_unavailable');
    }
    return null;
  }
  return createSelection({
    stream: opened.stream,
    maxFrameBytes: opened.maxFrameBytes,
    routeKind: opened.routeKind,
    tunnelId: opened.tunnelId,
    machineId: opened.machineId,
    compatibilityTransport: input.compatibilityTransport,
    cleanup: opened.close,
    waitForRelayReconnect: opened.waitForRelayReconnect,
    ...(input.callSignal ? { callSignal: input.callSignal } : {}),
  });
}
