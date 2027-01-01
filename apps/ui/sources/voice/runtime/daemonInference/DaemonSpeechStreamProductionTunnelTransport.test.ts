import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPlainMachineReadHttpResponseFixture } from '@/dev/testkit/fixtures/machineFixtures';
import {
  DirectRouteGrantRequestV2Schema} from '@happier-dev/protocol/machines/peer/mediation/directRouteGrantV2';
import { MACHINE_PLAIN_DATA_KEY_MARKER} from '@happier-dev/protocol/machines/machineStoredContent';
import {
  MachineLiveStreamRelayCapsV1Schema} from '@happier-dev/protocol/machines/peer/mediation/stream/v1';
import { PEER_TCP_TUNNEL_BINARY_FRAME_ENCODING_V2} from '@happier-dev/protocol/machines/peer/mediation/tunnel/encoding';
import {
  PEER_TCP_TUNNEL_STREAM_PATH} from '@happier-dev/protocol/machines/peer/mediation/tunnel/v1';
import { PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, PeerTcpTunnelRelayEnvelopeSchema} from '@happier-dev/protocol/machines/peer/mediation/tunnel/relay';
import {
  PEER_TCP_TUNNEL_RELAY_AUTHORIZATION_AUDIENCE_V1,
  type PeerTcpTunnelRelayAuthorizationV2,
} from '@happier-dev/protocol/machines/peer/mediation/tunnel/authorizationSchemas';
import { createSpeechTranscriptionApplicationAuthorityDigestV1 } from '@happier-dev/protocol/machines/peer/mediation/voiceMediaV1';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import type { DaemonVoiceInferenceSttStreamChunkResponse } from '@happier-dev/protocol';
import {
  decodePeerTcpTunnelBinarySubstreamFrame, decodePeerTcpTunnelBinaryFrameForSession,
  encodePeerTcpTunnelBinaryFrameForSubstream, type PeerTcpTunnelFrame,
  DEFAULT_MAX_PENDING_APPLICATION_DISPATCH_BYTES,
} from '@happier-dev/peer-transport/duplexFrames';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';

const network = await installSessionOpsNetworkBoundary();
vi.mock('@more-tech/react-native-libsodium', () => import('libsodium-wrappers'));
vi.mock('@/platform/cryptoRandom', () => import('@/platform/cryptoRandom.node'));
// Native require() consumers must read the same app-published Sync singleton
// as the Vite-imported Account restoration and storage owners.
const { loadSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
await loadSyncSingletonForTests();
const { createPlainAccountEncryptionCurrentnessFixture } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
const { restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
const { profileDefaults } = await import('@/sync/domains/profiles/profile');
const { createEncryptionFromAuthCredentials } = await import('@/auth/encryption/createEncryptionFromAuthCredentials');
const { resolveAccountScopedCryptoMaterialFromCredentials } = await import('@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials');
const { createAccountScopedCryptoMaterialSnapshotV1 } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
const { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } = await import('@happier-dev/protocol/account/encryptionKeyFingerprintV1');
const { resolveAccountStorageContext } = await import('@/sync/encryption/accountStorageContext');
const sodium = (await import('libsodium-wrappers')).default;
await sodium.ready;
const { createMachineFixture, waitForTestEvent } = await import('@/dev/testkit');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { storage } = await import('@/sync/domains/state/storage');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { getServerFeaturesSnapshot, primeServerFeaturesSnapshot, resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { DaemonVoiceInferenceClient } = await import('./DaemonVoiceInferenceClient');
const { openProductionVoiceMediaTunnel, createProductionDaemonSpeechStreamingSttTransport, resetProductionVoiceMediaDirectRouteFailures } = await import('./DaemonSpeechStreamProductionTunnelTransport');
const { daemonSpeechStreamDiagnostics } = await import('./daemonSpeechStreamDiagnostics');
const { installDaemonSpeechStreamQaRouteRequirement } = await import('./daemonSpeechStreamQaRouteRequirement');

const HOME = 'https://speech-peer.example.test';
const LOOPBACK_ORIGIN = 'http://127.0.0.1:39001';
const PORT = 3005;
const FORMAT = { sampleRateHz: 16_000, channelCount: 1, bitsPerSample: 16, ffmpegCodec: 'pcm_s16le' } as const;
const originalState = { settings: storage.getState().settings, machines: storage.getState().machines,
  machineListByServerId: storage.getState().machineListByServerId };
const originalAppliedServer = getAppliedActiveServerSnapshot();
const originalRuntimeAvailable = isAppliedActiveServerRuntimeAvailable();
let account: Awaited<ReturnType<typeof restoreServerAccountForTest>>;
let direct = true;
let relay = true;
let mintVersions = [2];
let applicationCaps: { maxDurationMs?: number; maxTotalBytes?: number } = {};
let startFailure: 'response' | 'throw' | null = null;
let finishFailure = false;
let cancelFailure: 'runtime_unavailable' | 'stream_not_found' | null = null;
let closeFailure = false;
let relayDenial = false;
let grantFailure = false;
let holdGrantResponse: ((signal: AbortSignal | null) => Promise<void>) | null = null;
let holdOpenResponse: ((signal: AbortSignal | null, response: Response) => Promise<Response>) | null = null;
let holdFeaturesResponse: ((signal: AbortSignal | null) => Promise<void>) | null = null;
let holdRelayConnect: ((boundary: typeof network.socketBoundaries[number]) => void) | null = null;
let authorization: PeerTcpTunnelRelayAuthorizationV2 | null = null;
/**
 * Plain Accounts only: this harness has no E2EE Machine-row fixture, so keyed
 * streams are pinned by the composed relay and tunnel unit tests (review F2).
 */
let accountE2ee = false;
let highestAcknowledgedInput = -1;
let streamGeneration = 7;
let holdPcmResponse: ((encodedBytes: number) => Promise<void | DaemonVoiceInferenceSttStreamChunkResponse>) | null = null;
const grants: unknown[] = [];
const opens: unknown[] = [];
const receivedPcm: Uint8Array[] = [];
const physicalSockets: typeof network.socketBoundaries = [];

function features() {
  return FeaturesResponseSchema.parse({ features: {
    voice: { enabled: true }, execution: { runs: { enabled: true } }, machines: {
      enabled: true, tunnel: { enabled: true, directPeer: { enabled: direct }, serverRouted: { enabled: true } },
      liveStream: { enabled: true, directPeer: { enabled: direct }, serverRouted: { enabled: relay } },
    },
  }, capabilities: { machines: {
    peerMediation: { tcpTunnelRelayAuthorizationMintVersions: mintVersions },
    tunnel: { directPeer: { allowedPorts: [] }, serverRouted: { supportedEncodings: [PEER_TCP_TUNNEL_BINARY_FRAME_ENCODING_V2] } },
    liveStream: { serverRouted: { caps: relay ? MachineLiveStreamRelayCapsV1Schema.parse({
      maxBitrateBps: 128_000, maxFramesPerSecond: 50, maxFrameBytes: 8_192, ...applicationCaps,
      maxConcurrentStreamsPerAccount: 2, maxConcurrentStreamsPerSocket: 1, maxConcurrentStreamsPerMachine: 2,
    }) : null, disabledReason: relay ? null : 'relay_not_enabled' } },
  } } });
}
function publishFeatures() {
  primeServerFeaturesSnapshot({ serverId: getActiveServerSnapshot().serverId,
    snapshot: { status: 'ready', features: features() } });
}
function selectMachine(hasEndpoint = true, httpPort: number | null = PORT, machineId = 'machine-1') {
  const machine = createMachineFixture({ id: machineId, activeAt: Date.now(),
    // A Sync-projected Machine always carries its storage mode; Plain Accounts publish the plain marker.
    ...(accountE2ee ? {} : { dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, storageMode: 'plain' as const }),
    daemonState: {
    httpPort,
    ...(hasEndpoint ? { peerMediation: { loopback: { endpoint: {
      v: 1, routeKind: 'loopback_direct', url: LOOPBACK_ORIGIN,
      endpointFingerprint: 'fingerprint-1', expiresAt: Date.now() + 600_000,
    } } } } : {}),
  } });
  storage.getState().applyMachines([machine], true, { sourceServerId: account.home.id });
}
function chunkResult(sequence: number, generation = streamGeneration) {
  return { ok: true, streamId: 'stream-1', generation, ackSeq: sequence,
    events: [{ type: 'partial', seq: sequence, text: 'hel', isEndpoint: false, confidence: null }] };
}
function finishResult(ackSeq: number) {
  return { ok: true, streamId: 'stream-1', generation: streamGeneration, ackSeq,
    finalText: 'hello', language: 'en', modelPackId: 'stt-pack-1', events: [] };
}
async function daemonResponse(substreamId: string, frame: Extract<PeerTcpTunnelFrame, { kind: 'data' }>) {
  const generation = streamGeneration;
  receivedPcm.push(frame.payload);
  highestAcknowledgedInput = frame.sequence;
  const response = await holdPcmResponse?.(frame.payload.byteLength);
  return encodePeerTcpTunnelBinaryFrameForSubstream({ substreamId, frame: {
    ...frame, direction: 'daemon_to_client', payload: new TextEncoder().encode(JSON.stringify(response ?? chunkResult(frame.sequence, generation))),
  } });
}

/** Only the browser WebSocket ABI is replaced; tunnel framing, policy and sender stay real. */
class NativeWebSocket {
  static instances: NativeWebSocket[] = [];
  binaryType?: string;
  onopen?: () => void;
  onmessage?: (event: { data: unknown }) => void;
  onerror?: (event: unknown) => void;
  onclose?: () => void;
  close = vi.fn(() => { if (closeFailure) throw new Error('native_close_failed'); });
  sent: Uint8Array[] = [];
  constructor(readonly url: string) {
    NativeWebSocket.instances.push(this);
    queueMicrotask(() => this.onopen?.());
  }
  send(payload: string | Uint8Array) {
    if (!(payload instanceof Uint8Array)) throw new Error('Expected binary tunnel bytes');
    this.sent.push(payload);
    const decoded = decodePeerTcpTunnelBinarySubstreamFrame({
      frame: payload, maxBinaryHeaderBytes: 65_536, maxRawPayloadBytes: 65_536,
    });
    if (decoded.ok && decoded.frame.kind === 'data') {
      void daemonResponse(decoded.substreamId, decoded.frame).then(data => this.onmessage?.({ data }));
    }
  }
}
async function mint(input: RequestInfo | URL, init?: RequestInit) {
  const url = new URL(String(input));
  if (url.pathname.endsWith('/tunnel/open')) {
    const open: unknown = JSON.parse(String(init?.body));
    opens.push(open);
    const tunnelId = (open as { tunnelId: string }).tunnelId;
    const response = Response.json({ v: 1, tunnelId, streamPath: PEER_TCP_TUNNEL_STREAM_PATH,
      encoding: PEER_TCP_TUNNEL_BINARY_FRAME_ENCODING_V2, initialWindowBytes: 1_048_576, maxFrameBytes: 65_536 });
    return holdOpenResponse ? await holdOpenResponse(init?.signal ?? null, response) : response;
  }
  if (!url.pathname.endsWith('/route-grants')) throw new Error('Unexpected peer HTTP path: ' + url.pathname);
  if (grantFailure) return Response.json({ ok: false, reasonCode: 'grant_missing' }, { status: 503 });
  const body: unknown = JSON.parse(String(init?.body));
  grants.push(body);
  await holdGrantResponse?.(init?.signal ?? null);
  const request = body as { kind?: string; scope: { tunnelId: string; applicationAttemptId: string; applicationAuthorityDigest: string }; relaySocketId: string; machineId: string };
  if (request.kind === 'ephemeral_ml_dsa_65') {
    const directRequest = DirectRouteGrantRequestV2Schema.parse(body);
    return Response.json({ ok: true, grant: {
      payload: { v: 2, grantId: 'grant-v2', accountId: 'artifact-account', machineId: directRequest.machineId,
        flowKind: directRequest.flowKind, routeKind: directRequest.routeKind, scope: directRequest.scope,
        iat: Date.now(), exp: Date.now() + 600_000, aud: 'happier-daemon-route-grant',
        endpointFingerprint: directRequest.endpointFingerprint, proofKind: directRequest.kind,
        ephemeralPublicKeyBase64Url: directRequest.ephemeralPublicKeyBase64Url },
      signature: { keyId: 'key-1', alg: 'ml-dsa-65', valueBase64Url: Buffer.from(new Uint8Array(3309).fill(2)).toString('base64url') },
    } });
  }
  authorization = {
    payload: { v: 2, grantId: 'relay-grant-1', accountId: 'artifact-account', targetMachineId: 'machine-1',
      flowKind: 'voice_media', routeKind: 'server_relay', tunnelId: request.scope.tunnelId,
      applicationKind: 'speech_transcription', applicationAttemptId: request.scope.applicationAttemptId,
      applicationAuthorityDigest: request.scope.applicationAuthorityDigest,
      relaySocketId: request.relaySocketId, destination: { host: '127.0.0.1', port: PORT },
      capProfileId: 'default', maxFrameBytes: 65_536, maxIdleMs: 30_000, maxDurationMs: 300_000,
      maxTotalBytes: 8_388_608, iat: Date.now(), exp: Date.now() + 600_000,
      aud: PEER_TCP_TUNNEL_RELAY_AUTHORIZATION_AUDIENCE_V1 },
    signature: { keyId: 'relay-key-1', alg: 'ml-dsa-65', valueBase64Url: 'signature' },
  };
  return Response.json({ ok: true, relayAuthorization: authorization });
}
async function sender() {
  const client = new DaemonVoiceInferenceClient({ createRequestId: () => 'request-1' });
  return await client.createStreamingSttSender({ packId: 'stt-pack-1', language: 'en' });
}
function receipt() { return daemonSpeechStreamDiagnostics.snapshot().lastBinaryTunnelReceipt; }
describe('DaemonSpeechStreamProductionTunnelTransport real producers', () => {
  beforeEach(async ({ task }) => {
    resetProductionVoiceMediaDirectRouteFailures();
    network.resetRequests();
    const home = await network.addHome(HOME, 'artifact-account');
    const e2eeKind = task.name.includes('secret credentials') ? 'secret'
      : task.name.includes('data-key credentials') ? 'data-key' : null;
    const contentKeyPair = e2eeKind === 'data-key' ? sodium.crypto_box_seed_keypair(new Uint8Array(32).fill(7)) : null;
    const credentials = e2eeKind === 'secret'
      ? { token: home.token, secret: Buffer.from(new Uint8Array(32).fill(1)).toString('base64url') }
      : contentKeyPair ? { token: home.token, encryption: {
        publicKey: Buffer.from(contentKeyPair.publicKey).toString('base64'),
        machineKey: Buffer.from(contentKeyPair.privateKey).toString('base64'),
      } } : { token: home.token };
    const encryption = e2eeKind ? await createEncryptionFromAuthCredentials(credentials) : null;
    const encryptedSettings = encryption ? await encryption.encryptRaw({}) : null;
    const materialSnapshot = e2eeKind ? createAccountScopedCryptoMaterialSnapshotV1({
      accountEncryptionMode: 'e2ee', material: resolveAccountScopedCryptoMaterialFromCredentials(credentials),
      ...(contentKeyPair ? { dataKeyPublicKey: contentKeyPair.publicKey } : {}),
    }) : null;
    direct = true; relay = true; mintVersions = [2]; applicationCaps = {};
    startFailure = null; finishFailure = false; cancelFailure = null; closeFailure = false; streamGeneration = 7;
    grantFailure = false; accountE2ee = e2eeKind !== null;
    holdGrantResponse = null; holdOpenResponse = null; holdFeaturesResponse = null; holdRelayConnect = null;
    authorization = null; highestAcknowledgedInput = -1;
    grants.length = 0; opens.length = 0; receivedPcm.length = 0;
    NativeWebSocket.instances.length = 0;
    vi.stubGlobal('WebSocket', NativeWebSocket);
    // Plain cases carry only tokens. The two legacy credential-kind vectors
    // restore actual E2EE Accounts and content fingerprints, never Plain keys.
    account = await restoreServerAccountForTest({ serverUrl: HOME, accountId: 'artifact-account', credentials,
      additionalRequestOrigins: [LOOPBACK_ORIGIN],
      credentialScope: 'restored-home', request: async (input, init) => {
        const path = new URL(String(input)).pathname;
        if (path === '/health') return new Response(null, { status: 200 });
        if (path === '/v1/features') {
          await holdFeaturesResponse?.(init?.signal ?? null);
          return Response.json(features());
        }
        if (path === '/v1/account/encryption') return Response.json({ mode: e2eeKind ? 'e2ee' : 'plain', updatedAt: 0 });
        if (path === '/v1/account/encryption/currentness') return Response.json(materialSnapshot ? {
          mode: 'e2ee', version: 0, signingKeyFingerprint: null,
          contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(materialSnapshot.contentPublicKeyFingerprint),
          updatedAt: 0, recipientEnvelopeReadiness: { status: 'available' },
        } : createPlainAccountEncryptionCurrentnessFixture({ version: 0, updatedAt: 0 }));
        if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: 'artifact-account', timestamp: 1 });
        if (path === '/v2/account/settings') return Response.json({ version: 0,
          content: encryptedSettings ? { t: 'encrypted', c: encryptedSettings } : { t: 'plain', v: {} } });
        if (path.endsWith('/route-grants') || path.endsWith('/tunnel/open')) return await mint(input, init);
        if (!e2eeKind) {
          const machine = createPlainMachineReadHttpResponseFixture(path, init);
          if (machine) return machine;
        }
        return null;
      } });
    await waitForTestEvent(storage.subscribe, () => storage.getState().profile.id, id => id === 'artifact-account');
    expect(storage.getState().profile.id).toBe('artifact-account');
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    storage.getState().applySettingsLocal({ experiments: true, featureToggles: {
      voice: true, 'execution.runs': true, 'voice.agent': true, 'voice.daemonInference': true, machines: true, 'machines.liveStream': true,
    }, voice: { ...storage.getState().settings.voice, executionMachine: {
      ...storage.getState().settings.voice.executionMachine, mode: 'fixed', machineId: 'machine-1',
    } } });
    // The Home's own first features answer would otherwise land on top of the case's.
    await getServerFeaturesSnapshot({ serverId: account.home.id });
    selectMachine();
    publishFeatures();
    network.setRpcResponder(async ({ method, payload }) => {
      const input = payload as { requestId?: string; finalSeq?: number };
      if (method.endsWith('.start')) {
        if (startFailure === 'throw') throw new Error('daemon_start_failed');
        if (startFailure === 'response') return { ok: false, errorCode: 'runtime_unavailable', error: 'daemon_start_failed' };
        highestAcknowledgedInput = -1;
        return { ok: true, requestId: input.requestId, streamId: 'stream-1', generation: streamGeneration, ackSeq: -1, format: FORMAT };
      }
      if (method.endsWith('.finish')) {
        if (finishFailure) return { ok: false, errorCode: 'runtime_unavailable', error: 'daemon_finish_failed' };
        return finishResult(highestAcknowledgedInput);
      }
      if (method.endsWith('.cancel')) {
        if (cancelFailure) return { ok: false, errorCode: cancelFailure, error: cancelFailure === 'stream_not_found'
          ? 'daemon_voice_inference_stream_not_found' : 'daemon_cancel_failed' };
        return { ok: true, streamId: 'stream-1', generation: streamGeneration };
      }
      throw new Error('Unexpected compatibility RPC: ' + method);
    });
    const configure: Parameters<typeof network.setSocketConfigurator>[0] = boundary => {
      if (!physicalSockets.includes(boundary)) physicalSockets.push(boundary);
      boundary.socket.id = 'socket-test';
      if (holdRelayConnect) boundary.socket.connect.mockImplementation(() => { holdRelayConnect?.(boundary); });
      boundary.socket.emit.mockImplementation((event, raw) => {
        if (event !== PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT) return;
        const envelope = PeerTcpTunnelRelayEnvelopeSchema.parse(raw);
        if (relayDenial && envelope.v === 1 && envelope.frame.kind === 'open') {
          boundary.trigger(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, PeerTcpTunnelRelayEnvelopeSchema.parse({
            ...envelope, frame: { v: 1, kind: 'abort', tunnelId: envelope.frame.open.tunnelId,
              reasonCode: 'relay_authorization_invalid' },
          }));
          return;
        }
        if (envelope.v !== 2) return;
        const session = decodePeerTcpTunnelBinaryFrameForSession({
          frame: envelope.frame, maxBinaryHeaderBytes: 65_536, maxRawPayloadBytes: 65_536,
        });
        if (session.ok && session.frame.kind === 'close') {
          if (closeFailure) throw new Error('native_close_failed');
          return;
        }
        const decoded = decodePeerTcpTunnelBinarySubstreamFrame({
          frame: envelope.frame, maxBinaryHeaderBytes: 65_536, maxRawPayloadBytes: 65_536,
        });
        if (decoded.ok && decoded.frame.kind === 'data') void daemonResponse(decoded.substreamId, decoded.frame).then(frame => {
          boundary.trigger(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, {
            v: 2, scopeUserId: 'artifact-account', sender: { kind: 'machine', machineId: 'machine-1' },
            recipient: { kind: 'user', socketId: boundary.socket.id },
            encoding: PEER_TCP_TUNNEL_BINARY_FRAME_ENCODING_V2, frame,
          });
        });
      });
    };
    physicalSockets.forEach(configure);
    network.socketBoundaries.forEach(configure);
    network.setSocketConfigurator(configure);
  });
  afterEach(async () => {
    vi.useRealTimers();
    holdGrantResponse = null;
    holdOpenResponse = null; holdFeaturesResponse = null; holdRelayConnect = null;
    holdPcmResponse = null;
    relayDenial = false;
    await account?.dispose();
    publishAppliedActiveServerSnapshot(originalAppliedServer, originalRuntimeAvailable);
    storage.setState(originalState);
    resetServerFeaturesClientForTests();
    vi.unstubAllGlobals(); vi.unstubAllEnvs();
  });

  it.each(['direct', 'relay'] as const)('admits one %s tunnel for a call across finished and cancelled utterances', async route => {
    direct = route === 'direct';
    selectMachine(direct); publishFeatures();
    const countRelayOpens = () => physicalSockets.flatMap(boundary => boundary.socket.emit.mock.calls)
      .filter(([event, payload]) => {
        if (event !== PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT) return false;
        const parsed = PeerTcpTunnelRelayEnvelopeSchema.safeParse(payload);
        return parsed.success && parsed.data.v === 1 && parsed.data.frame.kind === 'open';
      }).length;
    const relayOpensBefore = countRelayOpens();
    const call = new AbortController();
    const client = new DaemonVoiceInferenceClient({ createRequestId: () => 'request-1' });
    const next = () => client.createStreamingSttSender({
      sessionId: 'qa-session', packId: 'stt-pack-1', language: 'en', callSignal: call.signal,
    });
    try {
      const first = await next();
      await first.start();
      await first.pushChunk(new Uint8Array([1, 0]));
      await expect(first.finish()).resolves.toMatchObject({ ok: true, finalText: 'hello' });
      const interrupted = await next();
      await interrupted.start();
      await interrupted.cancel();
      const resumed = await next();
      await resumed.start();
      await resumed.pushChunk(new Uint8Array([2, 0]));
      await expect(resumed.finish()).resolves.toMatchObject({ ok: true, finalText: 'hello' });
      expect(grants).toHaveLength(1);
      expect(opens).toHaveLength(direct ? 1 : 0);
      expect(NativeWebSocket.instances).toHaveLength(direct ? 1 : 0);
      expect(countRelayOpens() - relayOpensBefore).toBe(direct ? 0 : 1);
      expect(receivedPcm).toEqual([new Uint8Array([1, 0]), new Uint8Array([2, 0])]);
      expect(receipt()?.localTransport).not.toBe('closed');
    } finally {
      call.abort();
    }
    await vi.waitFor(() => expect(receipt()?.localTransport).toBe('closed'));
  });

  it.each(['direct', 'relay'] as const)('keeps fresh %s call PCM alive when a cancelled utterance settles after capture restarts', async route => {
    direct = route === 'direct'; selectMachine(direct); publishFeatures();
    let request = 0;
    const client = new DaemonVoiceInferenceClient({ createRequestId: () => `request-${++request}` });
    const previousCall = new AbortController();
    const call = new AbortController();
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    let entered!: () => void;
    const appending = new Promise<void>(resolve => { entered = resolve; });
    const next = (signal: AbortSignal) => client.createStreamingSttSender({
      packId: 'stt-pack-1', language: 'en', callSignal: signal,
    });
    try {
      const previous = await next(previousCall.signal);
      await previous.start(); await previous.pushChunk(new Uint8Array([1, 0])); await previous.finish();
      previousCall.abort();
      streamGeneration += 1;
      const interrupted = await next(call.signal);
      expect(interrupted.transportKind).toBe('binary_tunnel');
      await interrupted.start();
      holdPcmResponse = async () => {
        entered(); await held;
        return { ok: false, errorCode: 'cancelled', error: 'daemon_voice_inference_cancelled' };
      };
      const abandoned = interrupted.pushChunk(new Uint8Array([2, 0])).catch(() => undefined);
      await appending;
      await interrupted.cancel(); await abandoned;
      streamGeneration += 1;
      const resumed = await next(call.signal);
      await resumed.start();
      holdPcmResponse = null;
      release();
      // Drain the old boundary reply after the new utterance has started.
      await new Promise<void>(resolve => setImmediate(resolve));
      await resumed.pushChunk(new Uint8Array([3, 0]));
      await resumed.pushChunk(new Uint8Array([4, 0]));
      await expect(resumed.finish()).resolves.toMatchObject({ ok: true, finalText: 'hello' });
      expect(grants).toHaveLength(2);
      expect(receivedPcm).toEqual([1, 2, 3, 4].map(value => new Uint8Array([value, 0])));
    } finally {
      release(); previousCall.abort(); call.abort();
    }
    await vi.waitFor(() => expect(receipt()?.localTransport).toBe('closed'));
  });

  it('readmits the next utterance on a changed Machine and retires the old tunnel', async () => {
    direct = true; selectMachine(); publishFeatures();
    const call = new AbortController();
    let request = 0;
    const client = new DaemonVoiceInferenceClient({ createRequestId: () => `request-${++request}` });
    const next = () => client.createStreamingSttSender({ packId: 'stt-pack-1', language: 'en', callSignal: call.signal });
    try {
      const first = await next(); await first.start(); await first.finish();
      const oldSocket = NativeWebSocket.instances[0];
      selectMachine(true, PORT, 'machine-2');
      storage.getState().applySettingsLocal({ voice: { ...storage.getState().settings.voice, executionMachine: {
        ...storage.getState().settings.voice.executionMachine, mode: 'fixed', machineId: 'machine-2',
      } } });
      const second = await next(); await second.start();
      await second.pushChunk(new Uint8Array([3, 0]));
      await expect(second.finish()).resolves.toMatchObject({ ok: true, finalText: 'hello' });
      expect(grants).toHaveLength(2); expect(opens).toHaveLength(2);
      expect(oldSocket.close).toHaveBeenCalledOnce();
      expect(receivedPcm).toEqual([new Uint8Array([3, 0])]);
    } finally { call.abort(); }
    await vi.waitFor(() => expect(receipt()?.localTransport).toBe('closed'));
  });

  it('admits a changed Machine while the previous Machine grant is still pending', async () => {
    direct = true; selectMachine(); publishFeatures();
    const call = new AbortController();
    let request = 0;
    let entered!: () => void;
    const requested = new Promise<void>(resolve => { entered = resolve; });
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    let nextGrantRequested = false;
    holdGrantResponse = () => {
      holdGrantResponse = async () => { nextGrantRequested = true; };
      entered(); return held;
    };
    const client = new DaemonVoiceInferenceClient({ createRequestId: () => `request-${++request}` });
    const next = () => client.createStreamingSttSender({ packId: 'stt-pack-1', language: 'en', callSignal: call.signal });
    const oldAdmission = next().catch(() => null);
    let newAdmission: ReturnType<typeof next> | undefined;
    try {
      await requested;
      selectMachine(true, PORT, 'machine-2');
      storage.getState().applySettingsLocal({ voice: { ...storage.getState().settings.voice, executionMachine: {
        ...storage.getState().settings.voice.executionMachine, mode: 'fixed', machineId: 'machine-2',
      } } });
      newAdmission = next();
      await vi.waitFor(() => expect(nextGrantRequested).toBe(true));
      const stream = await newAdmission; await stream.start(); await stream.finish();
      expect(grants).toMatchObject([{ machineId: 'machine-1' }, { machineId: 'machine-2' }]);
      release(); await oldAdmission;
      await vi.waitFor(() => expect(NativeWebSocket.instances[1]?.close).toHaveBeenCalledOnce());
    } finally {
      release(); call.abort();
      await oldAdmission; await newAdmission?.catch(() => undefined);
    }
  });

  it('readmits after a failed utterance retires the retained tunnel', async () => {
    direct = true; selectMachine(); publishFeatures();
    const call = new AbortController();
    let request = 0;
    const client = new DaemonVoiceInferenceClient({ createRequestId: () => `request-${++request}` });
    const next = () => client.createStreamingSttSender({ packId: 'stt-pack-1', language: 'en', callSignal: call.signal });
    try {
      const failed = await next(); await failed.start();
      finishFailure = true;
      await expect(failed.finish()).rejects.toMatchObject({ code: 'runtime_unavailable' });
      expect(receipt()?.localTransport).toBe('closed');
      finishFailure = false;
      const resumed = await next(); await resumed.start();
      await resumed.pushChunk(new Uint8Array([4, 0]));
      await expect(resumed.finish()).resolves.toMatchObject({ ok: true, finalText: 'hello' });
      expect(grants).toHaveLength(2); expect(opens).toHaveLength(2);
    } finally { call.abort(); }
    await vi.waitFor(() => expect(receipt()?.localTransport).toBe('closed'));
  });

  it('fails closed before native admission when QA requires an unavailable relay', async () => {
    vi.stubEnv('EXPO_PUBLIC_DEBUG', '1');
    relay = false; publishFeatures();
    const release = installDaemonSpeechStreamQaRouteRequirement({ sessionId: 'qa-session', routeKind: 'server_relay' });
    try {
      await expect(new DaemonVoiceInferenceClient({ createRequestId: () => 'request-1' })
        .createStreamingSttSender({ sessionId: 'qa-session', packId: 'stt-pack-1', language: 'en' }))
        .rejects.toThrow('voice_qa_required_server_relay_unavailable');
    } finally { release(); }
    expect(grants).toEqual([]); expect(NativeWebSocket.instances).toEqual([]);
  });
  it.each(['direct', 'relay', 'cancel'] as const)('keeps a slow %s grant owned by the Voice attempt instead of a five-second phase timer', async outcome => {
    direct = outcome === 'direct'; publishFeatures();
    const attempt = new AbortController();
    let entered!: () => void;
    const requested = new Promise<void>(resolve => { entered = resolve; });
    let release!: () => void;
    let requestSignal: AbortSignal | null = null;
    holdGrantResponse = signal => {
      requestSignal = signal;
      entered();
      return new Promise<void>((resolve, reject) => {
        release = resolve;
        const abort = () => reject(new DOMException('Voice attempt ended', 'AbortError'));
        if (signal?.aborted) abort();
        else signal?.addEventListener('abort', abort, { once: true });
      });
    };
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let settled = false;
    const opening = openProductionVoiceMediaTunnel({ machineTarget: { machineId: 'machine-1' },
      requestId: 'request-1', signal: attempt.signal,
      ...(direct ? {} : { requiredRouteKind: 'server_relay' as const }),
      authority: { v: 1, applicationKind: 'speech_transcription', applicationAttemptId: 'request-1',
        applicationAuthorityDigest: createSpeechTranscriptionApplicationAuthorityDigestV1('request-1') },
    }).then(result => { settled = true; return result; });
    try {
      await requested;
      await vi.advanceTimersByTimeAsync(6_000);
      expect(attempt.signal.aborted).toBe(false);
      expect(settled).toBe(false);
      if (outcome === 'cancel') {
        attempt.abort();
        await expect(opening).resolves.toBeNull();
        expect(requestSignal).toMatchObject({ aborted: true });
        expect(opens).toEqual([]);
      } else {
        release();
        const tunnel = await opening;
        expect(tunnel?.routeKind).toBe(direct ? 'loopback_direct' : 'server_relay');
        await tunnel?.close();
      }
    } finally {
      attempt.abort(); release?.();
      await opening;
    }
  });
  it.each(['open', 'body', 'features', 'relay'] as const)('keeps slow %s setup under the attempt lifecycle through completion and cancellation', async phase => {
    for (const cancel of [false, true]) {
      const attempt = new AbortController();
      let entered!: () => void;
      const requested = new Promise<void>(resolve => { entered = resolve; });
      let release = () => {};
      let requestSignal: AbortSignal | null = null;
      const hold = (signal: AbortSignal | null) => {
        requestSignal = signal;
        entered();
        return new Promise<void>((resolve, reject) => {
          const abort = () => { signal?.removeEventListener('abort', abort); reject(new DOMException('Voice attempt ended', 'AbortError')); };
          release = () => { signal?.removeEventListener('abort', abort); resolve(); };
          if (signal?.aborted) abort();
          else signal?.addEventListener('abort', abort, { once: true });
        });
      };
      direct = phase !== 'relay'; publishFeatures();
      if (phase === 'features') {
        holdFeaturesResponse = hold;
        resetServerFeaturesClientForTests();
      } else if (phase === 'relay') {
        const { disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
        const { serverScopedRpcSocketPool } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool');
        await disconnectActiveServerConnection();
        await serverScopedRpcSocketPool.stopAll();
        selectMachine(false); publishFeatures();
        holdRelayConnect = boundary => {
          entered();
          release = () => boundary.trigger('connect');
        };
      } else if (phase === 'open') {
        holdOpenResponse = async (signal, response) => { await hold(signal); return response; };
      } else {
        holdOpenResponse = async (signal, response) => {
          const bytes = new TextEncoder().encode(await response.text());
          return new Response(new ReadableStream<Uint8Array>({ start(controller) {
            void hold(signal).then(() => { controller.enqueue(bytes); controller.close(); }, error => controller.error(error));
          } }), { headers: { 'Content-Type': 'application/json' } });
        };
      }
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      let settled = false;
      const opening = openProductionVoiceMediaTunnel({ machineTarget: { machineId: 'machine-1' },
        requestId: 'request-1', signal: attempt.signal,
        ...(direct ? {} : { requiredRouteKind: 'server_relay' as const }),
        authority: { v: 1, applicationKind: 'speech_transcription', applicationAttemptId: 'request-1',
          applicationAuthorityDigest: createSpeechTranscriptionApplicationAuthorityDigestV1('request-1') },
      }).then(result => { settled = true; return result; });
      try {
        await requested;
        await vi.advanceTimersByTimeAsync(6_000);
        expect(attempt.signal.aborted).toBe(false);
        expect(settled).toBe(false);
        if (cancel) {
          attempt.abort();
          await expect(opening).resolves.toBeNull();
          if (phase !== 'relay') expect(requestSignal).toMatchObject({ aborted: true });
        } else {
          release();
          const tunnel = await opening;
          expect(tunnel?.routeKind).toBe(direct ? 'loopback_direct' : 'server_relay');
          await tunnel?.close();
        }
      } finally {
        attempt.abort(); release();
        await opening;
        vi.useRealTimers();
        holdOpenResponse = null; holdFeaturesResponse = null; holdRelayConnect = null;
      }
    }
  });
  it('admits direct voice without TCP port quotas and retires failed start before retry', async () => {
    const first = await sender(); expect(first.transportKind).toBe('binary_tunnel');
    startFailure = 'response';
    await expect(first.start()).rejects.toThrow();
    const socket = NativeWebSocket.instances[0]!;
    expect(socket.close).toHaveBeenCalledOnce(); expect(socket.onmessage).toBeUndefined();
    expect(receipt()).toMatchObject({ routeKind: 'loopback_direct', localTransport: 'closed' });
    startFailure = null;
    const retry = await sender(); await retry.start();
    await expect(retry.pushChunk(new Uint8Array([4, 5, 6]))).resolves.toMatchObject([{ text: 'hel' }]);
    await expect(retry.finish()).resolves.toMatchObject({ finalText: 'hello' });
    expect(receivedPcm).toEqual([new Uint8Array([4, 5, 6])]);
    expect(opens[0]).not.toHaveProperty('maxDurationMs');
    expect(network.requests.some(request => request.method.endsWith('.chunk'))).toBe(false);
  });
  it('preserves rejected direct start and retirement when native close itself throws', async () => {
    const stream = await sender(); startFailure = 'throw'; closeFailure = true;
    await expect(stream.start()).rejects.toThrow('daemon_start_failed');
    expect(NativeWebSocket.instances[0]!.onmessage).toBeUndefined();
    expect(receipt()).toMatchObject({ localTransport: 'closed' });
  });
  it('keeps daemon finish failure distinct from successful local retirement', async () => {
    const stream = await sender(); await stream.start(); finishFailure = true;
    await expect(stream.finish()).rejects.toMatchObject({ code: 'runtime_unavailable' });
    expect(receipt()).toMatchObject({ localTransport: 'closed', operation: { kind: 'finish', result: 'error' } });
  });
  it('keeps daemon cancel failure distinct from successful local retirement', async () => {
    const stream = await sender(); await stream.start(); cancelFailure = 'runtime_unavailable';
    await stream.cancel();
    expect(receipt()).toMatchObject({ localTransport: 'closed', operation: { kind: 'cancel', result: 'error' } });
  });
  it.each(['direct', 'relay'] as const)('completes %s cancellation when transport retirement already removed the admitted stream', async route => {
    direct = route === 'direct'; publishFeatures();
    const abort = new AbortController();
    const stream = await new DaemonVoiceInferenceClient({ createRequestId: () => 'request-1' })
      .createStreamingSttSender({ packId: 'stt-pack-1', language: 'en', signal: abort.signal });
    await stream.start();
    await stream.pushChunk(new Uint8Array([1, 2]));
    // The live daemon's transport-loss cleanup wins before this explicit cancel.
    // Its real wire result is stream_not_found, not a provider failure.
    cancelFailure = 'stream_not_found';
    abort.abort();
    await stream.cancel();
    await stream.cancel();
    expect(receipt()).toMatchObject({ routeKind: route === 'direct' ? 'loopback_direct' : 'server_relay',
      localTransport: 'closed', operation: { kind: 'cancel', result: 'ok' } });
    expect(network.requests.filter(request => request.method.endsWith('.cancel'))).toHaveLength(1);
  });
  it('uses the actual machine TCP preference to skip the direct Voice grant', async () => {
    storage.getState().applySettingsLocal({ peerMediationPreferencesV1: {
      v: 1, flows: { tcp_tunnel: { direct: 'disabled' } }, byMachineId: {},
    } });
    relay = false; publishFeatures();
    expect((await sender()).transportKind).toBe('json_rpc_compat');
    expect(grants).toEqual([]); expect(NativeWebSocket.instances).toEqual([]);
  });
  it.each(['secret', 'data-key'] as const)('uses current ephemeral V2 direct proofs independently of %s credentials', async credentialKind => {
    expect(credentialKind === 'secret' ? 'secret' in account.credentials : 'encryption' in account.credentials).toBe(true);
    expect(await TokenStorage.getCredentialsForServerUrl(HOME, { serverId: account.home.id })).toEqual(account.credentials);
    const accountStorage = await resolveAccountStorageContext(account.credentials, { usage: 'identity' });
    expect(accountStorage.mode).toBe('e2ee');
    expect(accountStorage.encryption).not.toBeNull();
    const tunnel = await openProductionVoiceMediaTunnel({ machineTarget: { machineId: 'machine-1' },
      requestId: 'request-1', signal: null, authority: { v: 1, applicationKind: 'speech_transcription', applicationAttemptId: 'request-1',
        applicationAuthorityDigest: createSpeechTranscriptionApplicationAuthorityDigestV1('request-1') } });
    expect(tunnel?.routeKind).toBe('loopback_direct');
    await tunnel?.close();
    expect(opens[0]).toMatchObject({ v: 2, routeKind: 'loopback_direct', proof: { kind: 'ephemeral_ml_dsa_65' } });
    expect(grants).toHaveLength(1);
  });
  it('settles an outstanding PCM packet when the loopback socket closes', async () => {
    direct = true; selectMachine(true); publishFeatures();
    const stream = await sender();
    expect(stream.transportKind).toBe('binary_tunnel');
    await stream.start();
    const socket = NativeWebSocket.instances[0]!;
    let acknowledge!: () => void;
    const held = new Promise<void>(resolve => { acknowledge = resolve; });
    holdPcmResponse = () => held;
    let outcome: unknown;
    const packet = stream.pushChunk(new Uint8Array([1, 0])).then(
      result => { outcome = result; },
      error => { outcome = error; },
    );
    let finishOutcome: unknown;
    const finishing = stream.finish().catch(error => { finishOutcome = error; });
    try {
      await vi.waitFor(() => expect(receivedPcm).toHaveLength(1));
      socket.onclose?.();
      await vi.waitFor(() => expect(outcome).toMatchObject({ message: 'daemon_voice_inference_substream_closed:peer_tunnel_stream_closed' }));
      await vi.waitFor(() => expect(finishOutcome).toBeInstanceOf(Error));
      expect(network.requests.some(request => request.method.endsWith('.finish'))).toBe(false);
      const sent = socket.sent.length;
      await expect(stream.pushChunk(new Uint8Array([2, 0]))).rejects.toThrow();
      expect(socket.sent).toHaveLength(sent);
    } finally {
      acknowledge();
      await stream.cancel().catch(() => undefined);
      await Promise.all([packet, finishing]);
    }
  });
  it('remembers a failed loopback open and admits only the relay on the next start', async () => {
    holdOpenResponse = async () => { throw new TypeError('Failed to fetch'); };
    const first = await sender();
    expect(first.transportKind).toBe('binary_tunnel');
    expect(receipt()?.routeKind).toBe('server_relay');
    const beforeGrants = grants.length;
    const beforeOpens = opens.length;
    const second = await sender();
    expect(second.transportKind).toBe('binary_tunnel');
    expect(receipt()?.routeKind).toBe('server_relay');
    expect(grants.length - beforeGrants).toBe(1);
    expect(opens.length - beforeOpens).toBe(0);
    // Withdrawal of the advertised endpoint invalidates the remembered failure.
    selectMachine(false);
    await sender();
    selectMachine();
    holdOpenResponse = null;
    await sender();
    expect(receipt()?.routeKind).toBe('loopback_direct');
    expect(opens.length - beforeOpens).toBe(1);
    holdOpenResponse = async () => { throw new TypeError('Failed to fetch'); };
    await sender();
    expect(receipt()?.routeKind).toBe('server_relay');
    resetProductionVoiceMediaDirectRouteFailures();
    holdOpenResponse = null;
    await sender();
    expect(receipt()?.routeKind).toBe('loopback_direct');
    expect(opens.length - beforeOpens).toBe(3);
  });
  it('returns compatibility without native admission when the machine has no daemon endpoint port', async () => {
    selectMachine(true, null);
    expect((await sender()).transportKind).toBe('json_rpc_compat');
    expect(grants).toEqual([]);
  });
  it.each(['loopback_direct', 'server_relay'] as const)('uses the hydrated active Home port for %s when its retained machine list has no daemon state', async route => {
    direct = route === 'loopback_direct'; publishFeatures(); selectMachine(direct);
    const machine = storage.getState().machines['machine-1']!;
    storage.setState({ machineListByServerId: {
      ...storage.getState().machineListByServerId,
      [account.home.id]: [{ ...machine, daemonState: null }],
    } });
    const stream = await sender();
    expect(stream.transportKind).toBe('binary_tunnel');
    await stream.start();
    await expect(stream.finish()).resolves.toMatchObject({ finalText: 'hello' });
    expect(receipt()).toMatchObject({ routeKind: route, localTransport: 'closed' });
    expect(route === 'loopback_direct' ? opens[0] : authorization?.payload)
      .toMatchObject({ destination: { host: '127.0.0.1', port: PORT } });
  });
  it('does not use a stale retained port when the focused Machine no longer publishes one', async () => {
    const retained = storage.getState().machines['machine-1']!;
    selectMachine(true, null);
    storage.setState({ machineListByServerId: {
      ...storage.getState().machineListByServerId, [account.home.id]: [retained],
    } });
    expect((await sender()).transportKind).toBe('json_rpc_compat');
    expect(grants).toEqual([]);
  });
  it('returns compatibility without native admission when target Home credentials are unavailable', async () => {
    expect(await TokenStorage.removeCredentialsForServerUrl(HOME, { serverId: account.home.id })).toBe(true);
    await expect(openProductionVoiceMediaTunnel({ machineTarget: { machineId: 'machine-1' }, requestId: 'request-1',
      signal: null, authority: { v: 1, applicationKind: 'speech_transcription', applicationAttemptId: 'request-1',
        applicationAuthorityDigest: createSpeechTranscriptionApplicationAuthorityDigestV1('request-1') } })).resolves.toBeNull();
    expect(grants).toEqual([]); expect(NativeWebSocket.instances).toEqual([]);
  });
  it.each([{}, { maxDurationMs: 60_000, maxTotalBytes: 960_000 }])('relays plain-Account PCM/final in its Account mode with caps %j', async caps => {
    direct = false; applicationCaps = caps; publishFeatures(); selectMachine(false);
    const stream = await sender(); expect(stream.transportKind).toBe('binary_tunnel'); await stream.start();
    const capture = Array.from({ length: 120 }, (_, frame) => new Uint8Array(640).fill(frame));
    await Promise.all(capture.map(pcm => stream.pushChunk(pcm)));
    await expect(stream.finish()).resolves.toMatchObject({ finalText: 'hello' });
    expect(Buffer.concat(receivedPcm)).toEqual(Buffer.concat(capture));
    expect(receivedPcm.some(pcm => pcm.byteLength > 640)).toBe(true);
    // The Machine RPC owner sealed the start plain, so the stream is plain (never inferred from a key).
    expect(receipt()).toMatchObject({ relayEvidence: 'plain_account', localTransport: 'closed' });
    expect(grants).toHaveLength(1);
    expect(network.requests.filter(request => request.method.endsWith('.chunk'))).toHaveLength(0);
    expect(grants[0]).toMatchObject({ scope: caps });
    expect((grants[0] as { scope: unknown }).scope).not.toHaveProperty('maxIdleMs');
  });
  it('forwards byte charges through production selection while relay responses are held', async () => {
    direct = false; publishFeatures(); selectMachine(false);
    const replies: Array<() => void> = [];
    let offeredChunks = 0;
    let receivedChunks = 0;
    const transportEvents = new EventTarget();
    const notifyTransport = () => transportEvents.dispatchEvent(new Event('transport'));
    const subscribeTransport = (listener: () => void) => {
      transportEvents.addEventListener('transport', listener);
      return () => transportEvents.removeEventListener('transport', listener);
    };
    let retainedBytes = 0;
    let peakRetainedBytes = 0;
    holdPcmResponse = async encodedBytes => {
      receivedChunks++;
      retainedBytes += encodedBytes;
      peakRetainedBytes = Math.max(peakRetainedBytes, retainedBytes);
      try {
        await new Promise<void>(resolve => { replies.push(resolve); notifyTransport(); });
      } finally {
        retainedBytes -= encodedBytes;
      }
    };
    const stream = await new DaemonVoiceInferenceClient({
      createRequestId: () => 'request-1',
      createStreamingSttTransport: async input => {
        // Observe the real producer without replacing its policy, framing or
        // forwarding. Only the remote response boundary above is held.
        const selected = await createProductionDaemonSpeechStreamingSttTransport(input);
        if (!selected) throw new Error('expected production relay transport');
        return { ...selected, transport: { ...selected.transport, chunk: request => {
          offeredChunks++;
          return selected.transport.chunk(request);
        } } };
      },
    }).createStreamingSttSender({ packId: 'stt-pack-1', language: 'en' });
    try {
      await stream.start();
      const capture = Array.from({ length: 425 }, (_, frame) => new Uint8Array(640).fill(frame % 256));
      const outcomes = capture.map(pcm => stream.pushChunk(pcm).then(events => ({ events }), (error: unknown) => ({ error })));
      await waitForTestEvent(subscribeTransport, () => expect(replies.length).toBe(8));
      for (const release of replies.splice(0)) release();
      await Promise.all(outcomes.slice(0, 8));
      await new Promise<void>(resolve => setImmediate(resolve));
      await waitForTestEvent(subscribeTransport, () => expect(receivedChunks === offeredChunks).toBe(true));
      expect(peakRetainedBytes).toBeLessThanOrEqual(DEFAULT_MAX_PENDING_APPLICATION_DISPATCH_BYTES);
      let finished = false;
      const finishing = stream.finish().then(result => { finished = true; notifyTransport(); return { result }; }, (error: unknown) => { finished = true; notifyTransport(); return { error }; });
      while (!finished) {
        await waitForTestEvent(subscribeTransport, () => expect(finished || replies.length > 0).toBe(true));
        for (const release of replies.splice(0)) release();
      }
      expect(await finishing).toMatchObject({ result: { ok: true, finalText: 'hello' } });
      expect((await Promise.all(outcomes)).some(outcome => 'error' in outcome)).toBe(false);
      expect(Buffer.concat(receivedPcm)).toEqual(Buffer.concat(capture));
    } finally {
      for (const release of replies.splice(0)) release();
      holdPcmResponse = null;
      await stream.cancel();
    }
  });

  it('fails the first packet without daemon intake when the real relay reader receives an OPEN denial', async () => {
    direct = false; relayDenial = true; publishFeatures(); selectMachine(false);
    const stream = await sender();
    await stream.start();
    await expect(stream.pushChunk(new Uint8Array(640).fill(1))).rejects.toThrow();
    expect(receivedPcm).toEqual([]);
    // Start establishes the Plain Account mode before the denied first packet;
    // the sender's failure path still retires the stream and closes the tunnel.
    await vi.waitFor(() => expect(receipt()).toMatchObject({ relayEvidence: 'plain_account', localTransport: 'closed' }));
    expect(network.requests.some(request => request.method.endsWith('.cancel'))).toBe(true);
  });
  it('fails closed before Socket/grant admission when relay mint V2 is not advertised', async () => {
    direct = false; mintVersions = []; publishFeatures();
    expect((await sender()).transportKind).toBe('json_rpc_compat'); expect(grants).toEqual([]);
  });
  it('keeps native relay close failure distinct from the rejected daemon start', async () => {
    direct = false; publishFeatures(); selectMachine(false);
    const stream = await sender(); startFailure = 'throw'; closeFailure = true;
    await expect(stream.start()).rejects.toThrow('daemon_start_failed');
    expect(receipt()).toMatchObject({ routeKind: 'server_relay', localTransport: 'close_failed' });
  });
  it('keeps finished relay dictation when sending close fails', async () => {
    direct = false; publishFeatures(); selectMachine(false);
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot(), false);
    const stream = await sender();
    expect(stream.transportKind).toBe('binary_tunnel');
    await stream.start();
    const relaySocket = physicalSockets.slice().reverse().find(boundary => boundary.socket.emit.mock.calls.some(([event]) =>
      event === PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT));
    expect(relaySocket?.socket.connected).toBe(true);
    vi.stubEnv('EXPO_PUBLIC_HAPPIER_SCOPED_RPC_SOCKET_IDLE_DISCONNECT_MS', '0');
    closeFailure = true;
    await expect(stream.finish()).resolves.toMatchObject({ finalText: 'hello' });
    expect(receipt()).toMatchObject({
      routeKind: 'server_relay', localTransport: 'close_failed', operation: { kind: 'finish', result: 'ok' },
    });
    await vi.waitFor(() => expect(relaySocket?.socket.connected).toBe(false));
  });
  it('fails closed to compatibility when the actual V2 grant mint is unavailable', async () => {
    grantFailure = true; relay = false; publishFeatures();
    expect((await sender()).transportKind).toBe('json_rpc_compat');
    expect(NativeWebSocket.instances).toEqual([]); expect(network.requests).toEqual([]);
  });
  it('uses compatibility when physical relay Socket connection is unavailable', async () => {
    direct = false; publishFeatures();
    // A native connection with no assigned Socket id cannot receive a socket-
    // bound relay grant. Exercise that physical ABI instead of replacing its owner.
    physicalSockets.forEach(boundary => { boundary.socket.id = ''; });
    network.setSocketConfigurator(boundary => { boundary.socket.id = ''; });
    expect((await sender()).transportKind).toBe('json_rpc_compat');
  });
});
afterAll(() => network.dispose());
