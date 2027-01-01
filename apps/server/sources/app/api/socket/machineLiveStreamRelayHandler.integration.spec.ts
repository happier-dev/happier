import { io as createClient, type Socket as ClientSocket } from 'socket.io-client';

import { createDeferred } from '@/testkit/createDeferred';
import { startRedisAdapterRecoveryCluster } from '@/testkit/redisAdapterRecoveryCluster';
import { createPeerMediationViewerSocketOwnershipVerifier } from './viewerSocketOwnership';
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';

import {
  MACHINE_LIVE_STREAM_SOCKET_EVENT,
  MACHINE_LIVE_STREAM_RELAY_AUTHORIZATION_AUDIENCE_V1,
  MachineLiveStreamWireFrameV1Schema as MachineLiveStreamFrameV1Schema,
  MachineLiveStreamRelayEnvelopeV1Schema,
  MachineLiveStreamReceiptV1Schema,
  PEER_MEDIATION_RECEIPTS,
  createMachineLiveStreamRelayAuthorizationSigningInputV1,
  type MachineLiveStreamWireFrameV1 as MachineLiveStreamFrameV1,
} from '@happier-dev/protocol';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { deriveMlDsa65PublicKey, signMlDsa65 } from '@happier-dev/protocol/crypto/mlDsa65';

import { createFakeSocket as createSocketFixture, getSocketHandler } from '../testkit/socketHarness';
import type { machineLiveStreamRelayHandler } from './machineLiveStreamRelayHandler';
import { TEST_MACHINE_INSTALLATION_ID } from '../testkit/machineAdmissionPersistenceBoundary';
import { getMachineInstallationSocketRoom } from '../socketRooms';

vi.mock('@/storage/db', async () => {
  const { createMachineAdmissionPersistenceBoundary } = await import('../testkit/machineAdmissionPersistenceBoundary');
  return { db: createMachineAdmissionPersistenceBoundary('user-1').db };
});

vi.mock('@/storage/prisma', async importOriginal => {
  const { db } = await import('@/storage/db');
  return {
    ...await importOriginal<typeof import('@/storage/prisma')>(),
    withSqliteReadSnapshot: db.$transaction,
  };
});

type MachineLiveStreamRelayEnvelope = ReturnType<typeof MachineLiveStreamRelayEnvelopeV1Schema.parse>;

type LiveStreamRelaySocket = Parameters<typeof machineLiveStreamRelayHandler>[1];

const socketsToDisconnect: ReturnType<typeof createSocketFixture>[] = [];

function createFakeSocket(...args: Parameters<typeof createSocketFixture>) {
  const socket = createSocketFixture(...args);
  socketsToDisconnect.push(socket);
  return socket;
}

function payloadBase64ForBytes(bytes: number): string {
  return Buffer.from(new Uint8Array(bytes)).toString('base64');
}

function frame(overrides: Partial<MachineLiveStreamFrameV1> = {}): MachineLiveStreamFrameV1 {
  const payloadSizeBytes = overrides.payloadSizeBytes ?? 3;
  return {
    v: 1,
    streamId: 'stream_1',
    sequence: 1,
    timestampMs: 1_000,
    payloadKind: 'image_keyframe',
    payloadEncoding: 'binary_base64',
    payload: { t: 'plain', v: payloadBase64ForBytes(payloadSizeBytes) },
    payloadSizeBytes,
    ...overrides,
  };
}

type LiveStreamCaps = Readonly<{
  maxBitrateBps: number;
  maxFramesPerSecond: number;
  maxFrameBytes: number;
  maxDurationMs: number;
  maxTotalBytes: number;
}>;

function liveStreamCaps(overrides: Partial<LiveStreamCaps> = {}): LiveStreamCaps {
  return {
    maxBitrateBps: 64_000,
    maxFramesPerSecond: 12,
    maxFrameBytes: 32_000,
    maxDurationMs: 60_000,
    maxTotalBytes: 8,
    ...overrides,
  };
}

const relaySigningKeyPair = { publicKey: deriveMlDsa65PublicKey(new Uint8Array(32).fill(17)), secretKey: new Uint8Array(32).fill(17) };
const relayAuthorizationTrustRoots = [{
  keyId: 'relay-key-1',
  publicKey: Buffer.from(relaySigningKeyPair.publicKey).toString('base64url'),
}] as const;

function relayAuthorization(
  streamId = 'stream_1',
  caps: LiveStreamCaps = liveStreamCaps(),
  validity: Partial<Readonly<{ iat: number; exp: number }>> = {},
) {
  const payload = {
    v: 1 as const,
    grantId: `relay-grant-${streamId}`,
    accountId: 'user-1',
    sourceMachineId: 'machine-source',
    targetMachineId: 'machine-target',
    flowKind: 'live_stream' as const,
    routeKind: 'server_relay' as const,
    streamId,
    streamFamily: 'screen',
    ...caps,
    iat: validity.iat ?? 900,
    exp: validity.exp ?? 61_000,
    aud: MACHINE_LIVE_STREAM_RELAY_AUTHORIZATION_AUDIENCE_V1,
  };
  const signingInput = Buffer.from(createMachineLiveStreamRelayAuthorizationSigningInputV1(payload), 'utf8');
  return {
    payload,
    signature: {
      keyId: 'relay-key-1',
      alg: 'ml-dsa-65',
      valueBase64Url: Buffer.from(signMlDsa65(signingInput, relaySigningKeyPair.secretKey)).toString('base64url'),
    },
  };
}

function selfAssertedRelayAuthorization(streamId = 'stream_1', caps: LiveStreamCaps = liveStreamCaps()) {
  return {
    v: 1,
    accountId: 'user-1',
    sourceMachineId: 'machine-source',
    targetMachineId: 'machine-target',
    flowKind: 'live_stream',
    routeKind: 'server_relay',
    streamId,
    streamFamily: 'screen',
    ...caps,
    issuedAtMs: 900,
    expiresAtMs: 61_000,
  };
}

function startMessage(
  streamId = 'stream_1',
  authorization?: ReturnType<typeof relayAuthorization> | ReturnType<typeof selfAssertedRelayAuthorization> | null,
  capOverrides: Partial<LiveStreamCaps> = {},
) {
  const caps = liveStreamCaps(capOverrides);
  const resolvedAuthorization = authorization === undefined ? relayAuthorization(streamId, caps) : authorization;
  return {
    v: 1,
    sourceMachineId: 'machine-source',
    targetMachineId: 'machine-target',
    message: {
      kind: 'start',
      startRequest: {
        v: 1,
        streamId,
        streamFamily: 'screen',
        routeKind: 'server_relay',
        sourceMachineId: 'machine-source',
        targetMachineId: 'machine-target',
        ...caps,
        ...(resolvedAuthorization ? { authorization: resolvedAuthorization } : {}),
      },
    },
  } as const;
}

const relayCaps = {
  maxBitrateBps: 64_000,
  maxFramesPerSecond: 12,
  maxFrameBytes: 32_000,
  maxDurationMs: 60_000,
  maxTotalBytes: 8,
  maxConcurrentStreamsPerAccount: 2,
  maxConcurrentStreamsPerSocket: 1,
  maxConcurrentStreamsPerMachine: 1,
} as const;

const verifyUserOneViewerSocketOwnership = async ({ accountId }: Readonly<{
  accountId: string;
  socketId: string;
}>): Promise<boolean> => accountId === 'user-1';

function viewerRelayAuthorization(
  viewerSocketId: string,
  streamId = 'stream_1',
  caps: LiveStreamCaps = liveStreamCaps(),
  validity: Partial<Readonly<{ iat: number; exp: number }>> = {},
) {
  const base = relayAuthorization(streamId, caps, validity);
  const payload = { ...base.payload, viewerSocketId };
  const signingInput = Buffer.from(createMachineLiveStreamRelayAuthorizationSigningInputV1(payload), 'utf8');
  return {
    payload,
    signature: {
      keyId: 'relay-key-1',
      alg: 'ml-dsa-65',
      valueBase64Url: Buffer.from(signMlDsa65(signingInput, relaySigningKeyPair.secretKey)).toString('base64url'),
    },
  };
}

function viewerStartMessage(
  viewerSocketId: string,
  streamId = 'stream_1',
  capOverrides: Partial<LiveStreamCaps> = {},
  validity: Partial<Readonly<{ iat: number; exp: number }>> = {},
) {
  const caps = liveStreamCaps(capOverrides);
  const authorization = viewerRelayAuthorization(viewerSocketId, streamId, caps, validity);
  return {
    v: 1,
    sourceMachineId: 'machine-source',
    targetMachineId: 'machine-target',
    viewerSocketId,
    message: {
      kind: 'start',
      startRequest: {
        v: 1,
        streamId,
        streamFamily: 'screen',
        routeKind: 'server_relay',
        sourceMachineId: 'machine-source',
        targetMachineId: 'machine-target',
        viewerSocketId,
        ...caps,
        authorization,
      },
    },
  } as const;
}

function personalViewerStartMessage(
  viewerSocketId: string,
  validity: Partial<Readonly<{ iat: number; exp: number }>> = {},
  bindingOverrides: Partial<Readonly<{ viewerAccountId: string; sourceMachineInstallationId: string; sourceOccurrenceId: string }>> = {},
  streamId = 'stream_personal',
) {
  const base = viewerStartMessage(viewerSocketId, streamId, { maxTotalBytes: 1_000 }, validity);
  const payload = {
    ...base.message.startRequest.authorization.payload,
    v: 2 as const,
    targetMachineId: 'machine-source',
    sourceMachineInstallationId: bindingOverrides.sourceMachineInstallationId ?? TEST_MACHINE_INSTALLATION_ID,
    viewerAccountId: bindingOverrides.viewerAccountId ?? 'guest-1',
    sourceId: 'personal-screen',
    personalSourceAdmission: {
      homeServerIdentityId: 'home-1',
      actorAccountId: bindingOverrides.viewerAccountId ?? 'guest-1',
      streamFamily: 'screen',
      sourceId: 'personal-screen',
      sourceOccurrenceId: bindingOverrides.sourceOccurrenceId ?? 'occurrence-1',
    },
  };
  const signature = {
    ...base.message.startRequest.authorization.signature,
    valueBase64Url: Buffer.from(signMlDsa65(
      Buffer.from(createMachineLiveStreamRelayAuthorizationSigningInputV1(payload), 'utf8'),
      relaySigningKeyPair.secretKey,
    )).toString('base64url'),
  };
  return { ...base, targetMachineId: 'machine-source', message: { ...base.message, startRequest: {
    ...base.message.startRequest, targetMachineId: 'machine-source', sourceId: payload.sourceId,
    sourceOccurrenceId: payload.personalSourceAdmission.sourceOccurrenceId, authorization: { payload, signature },
  } } } as const;
}

function selfTargetRelayAuthorization(streamId = 'stream_1', caps: LiveStreamCaps = liveStreamCaps()) {
  const base = relayAuthorization(streamId, caps);
  const payload = { ...base.payload, targetMachineId: 'machine-source' };
  const signingInput = Buffer.from(createMachineLiveStreamRelayAuthorizationSigningInputV1(payload), 'utf8');
  return {
    payload,
    signature: {
      keyId: 'relay-key-1',
      alg: 'ml-dsa-65',
      valueBase64Url: Buffer.from(signMlDsa65(signingInput, relaySigningKeyPair.secretKey)).toString('base64url'),
    },
  };
}

function selfTargetStartMessage(streamId = 'stream_1', capOverrides: Partial<LiveStreamCaps> = {}) {
  const caps = liveStreamCaps(capOverrides);
  const authorization = selfTargetRelayAuthorization(streamId, caps);
  return {
    v: 1,
    sourceMachineId: 'machine-source',
    targetMachineId: 'machine-source',
    message: {
      kind: 'start',
      startRequest: {
        v: 1,
        streamId,
        streamFamily: 'screen',
        routeKind: 'server_relay',
        sourceMachineId: 'machine-source',
        targetMachineId: 'machine-source',
        ...caps,
        authorization,
      },
    },
  } as const;
}

function emittedFrames(emit: Mock): MachineLiveStreamFrameV1[] {
  const frames: MachineLiveStreamFrameV1[] = [];
  for (const [event, payload] of emit.mock.calls) {
    if (event !== MACHINE_LIVE_STREAM_SOCKET_EVENT) continue;
    const parsed = MachineLiveStreamFrameV1Schema.safeParse(
      (payload as { message?: { kind?: unknown; frame?: unknown } }).message?.frame,
    );
    if (parsed.success) frames.push(parsed.data);
  }
  return frames;
}

describe('machineLiveStreamRelayHandler', () => {
  afterEach(async () => {
    // Exercise real teardown so owner state is isolated without recompiling the protocol graph.
    for (const socket of socketsToDisconnect.splice(0)) await socket.handlers.get('disconnect')?.();
    vi.restoreAllMocks();
  });

  it.each(['plain', 'e2ee'] as const)('relays an admitted personal source to its guest tab and routes guest credit, sideband, renewal and stop to the custodian (%s)', async mode => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const { db } = await import('@/storage/db');
    const machineReads = vi.spyOn(db.machine, 'findUnique');
    const delivered: Array<{ room: string; payload: unknown }> = [];
    const source = createFakeSocket({ id: 'personal-source', data: { clientType: 'machine-scoped',
      machineId: 'machine-source', verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID } });
    const viewer = createFakeSocket({ id: 'personal-viewer', data: { clientType: 'user-scoped' } });
    const context = {
      io: { to: (room: string) => ({ emit: (_event: string, payload: unknown) => delivered.push({ room, payload }) }) },
      resolveAccountEncryptionMode: async () => mode,
      serverRoutedLiveStreamEnabled: true, relayCaps: { ...relayCaps, maxTotalBytes: 1_000 }, relayAuthorizationTrustRoots,
      verifyViewerSocketOwnership: async ({ accountId, socketId }: { accountId: string; socketId: string }) => accountId === 'guest-1' && socketId === viewer.id,
      nowMs: () => 1_000,
    };
    machineLiveStreamRelayHandler('user-1', source as unknown as LiveStreamRelaySocket, context);
    machineLiveStreamRelayHandler('guest-1', viewer as unknown as LiveStreamRelaySocket, context);
    const produce = getSocketHandler(source, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    const consume = getSocketHandler(viewer, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    const start = personalViewerStartMessage(viewer.id, { exp: 2_000 });
    const envelope = { v: 1, sourceMachineId: 'machine-source', targetMachineId: 'machine-source', viewerSocketId: viewer.id } as const;
    await produce(start);
    expect(source.emit).not.toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, expect.anything());
    machineReads.mockClear();
    const personalFrame = frame({ streamId: 'stream_personal', ...(mode === 'e2ee' ? { payload: { t: 'encrypted', c: 'YWJj' } } : {}) });
    await produce({ ...envelope, message: { kind: 'frame', frame: personalFrame } });
    expect(delivered).toContainEqual({ room: viewer.id, payload: expect.objectContaining({ message: { kind: 'frame', frame: expect.objectContaining({ streamId: 'stream_personal' }) } }) });
    const ack = { ...envelope, message: { kind: 'control', control: { v: 1, streamId: 'stream_personal', kind: 'ack', nextSequence: 2 } } };
    await consume(ack);
    const sourceRoom = getMachineInstallationSocketRoom('user-1', 'machine-source', TEST_MACHINE_INSTALLATION_ID);
    expect(delivered).toContainEqual({ room: sourceRoom, payload: ack });
    const sideband = { ...envelope, message: { kind: 'sideband_control', control: { v: 1, streamId: 'stream_personal', payload: mode === 'e2ee' ? { t: 'encrypted', c: 'YWJj' } : { t: 'plain', v: {
      v: 1, streamId: 'stream_personal', sourceId: 'personal-screen', eventId: 'input-1', kind: 'tap', x: 0.5, y: 0.5,
    } } } } };
    await consume(sideband);
    expect(delivered).toContainEqual({ room: sourceRoom, payload: sideband });
    const renewed = personalViewerStartMessage(viewer.id, { exp: 5_000 });
    const renew = { ...renewed, message: { kind: 'renew', startRequest: renewed.message.startRequest } };
    await consume(renew);
    expect(delivered).toContainEqual({ room: sourceRoom, payload: renew });
    const stop = { ...envelope, message: { kind: 'control', control: { v: 1, streamId: 'stream_personal', kind: 'stop' } } };
    await consume(stop);
    expect(delivered).toContainEqual({ room: sourceRoom, payload: stop });
    expect(machineReads).not.toHaveBeenCalled();
    expect(delivered.some(value => value.room.includes(':guest-1:'))).toBe(false);
    await produce({ ...envelope, message: { kind: 'frame', frame: frame({ streamId: 'stream_personal', sequence: 2 }) } });
    expect(source.emit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, expect.objectContaining({ error: 'live_stream_start_required' }));
    machineReads.mockRestore();
  });

  it.each(['viewer', 'source'] as const)('isolates the admitted personal viewer Account, tab, source socket and renewal occurrence, then cleans up on %s disconnect', async disconnecting => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const delivered: Array<{ room: string; payload: unknown }> = [];
    const source = createFakeSocket({ id: 'personal-source', data: { clientType: 'machine-scoped',
      machineId: 'machine-source', verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID } });
    const viewer = createFakeSocket({ id: 'personal-viewer', data: { clientType: 'user-scoped' } });
    const otherTab = createFakeSocket({ id: 'other-tab', data: { clientType: 'user-scoped' } });
    const otherAccount = createFakeSocket({ id: viewer.id, data: { clientType: 'user-scoped' } });
    const otherSource = createFakeSocket({ id: 'other-source', data: { ...source.data } });
    const replacedSource = createFakeSocket({ id: 'replaced-source', data: { ...source.data, verifiedMachineInstallationId: 'other-installation' } });
    const context = {
      io: { to: (room: string) => ({ emit: (_event: string, payload: unknown) => delivered.push({ room, payload }) }) },
      resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
      serverRoutedLiveStreamEnabled: true, relayCaps: { ...relayCaps, maxTotalBytes: 1_000 }, relayAuthorizationTrustRoots,
      verifyViewerSocketOwnership: async ({ accountId, socketId }: { accountId: string; socketId: string }) => accountId === 'guest-1' && socketId === viewer.id,
      nowMs: () => 1_000,
    };
    for (const [accountId, endpoint] of [
      ['user-1', source], ['guest-1', viewer], ['guest-1', otherTab], ['other-account', otherAccount],
      ['other-account', otherSource], ['user-1', replacedSource],
    ] as const) machineLiveStreamRelayHandler(accountId, endpoint as unknown as LiveStreamRelaySocket, context);
    const produce = getSocketHandler(source, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    const consume = getSocketHandler(viewer, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    await produce(personalViewerStartMessage(viewer.id));
    expect(source.emit).not.toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, expect.anything());
    const envelope = { v: 1, sourceMachineId: 'machine-source', targetMachineId: 'machine-source', viewerSocketId: viewer.id } as const;
    const stop = { ...envelope, message: { kind: 'control', control: { v: 1, streamId: 'stream_personal', kind: 'stop' } } };
    await getSocketHandler(otherTab, MACHINE_LIVE_STREAM_SOCKET_EVENT)({ ...stop, viewerSocketId: otherTab.id });
    await getSocketHandler(otherAccount, MACHINE_LIVE_STREAM_SOCKET_EVENT)(stop);
    await getSocketHandler(otherSource, MACHINE_LIVE_STREAM_SOCKET_EVENT)(stop);
    await getSocketHandler(replacedSource, MACHINE_LIVE_STREAM_SOCKET_EVENT)(stop);
    await getSocketHandler(otherAccount, 'disconnect')();
    await getSocketHandler(otherTab, 'disconnect')();
    expect(delivered).toEqual([]);
    for (const changedBinding of [
      { sourceOccurrenceId: 'other-occurrence' }, { viewerAccountId: 'other-account' },
      { sourceMachineInstallationId: 'other-installation' },
    ]) {
      viewer.emit.mockClear();
      const renewed = personalViewerStartMessage(viewer.id, { exp: 70_000 }, changedBinding);
      await consume({ ...renewed, message: { kind: 'renew', startRequest: renewed.message.startRequest } });
      expect(viewer.emit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, expect.objectContaining({ error: 'live_stream_authorization_mismatch' }));
    }
    expect(delivered).toEqual([]);
    await produce({ ...envelope, message: { kind: 'frame', frame: frame({ streamId: 'stream_personal' }) } });
    expect(delivered).toHaveLength(1);
    expect(delivered[0]?.room).toBe(viewer.id);
    delivered.length = 0;
    await getSocketHandler(disconnecting === 'viewer' ? viewer : source, 'disconnect')();
    expect(delivered).toEqual([{ room: disconnecting === 'viewer' ? getMachineInstallationSocketRoom('user-1', 'machine-source', TEST_MACHINE_INSTALLATION_ID) : viewer.id,
      payload: expect.objectContaining({ message: { kind: 'control', control: expect.objectContaining({ kind: 'stop', reasonCode: disconnecting === 'viewer' ? 'viewer_disconnected' : 'socket_disconnected' }) } }) }]);
    if (disconnecting === 'viewer') {
      await produce({ ...envelope, message: { kind: 'frame', frame: frame({ streamId: 'stream_personal', sequence: 2 }) } });
      expect(source.emit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, expect.objectContaining({ error: 'live_stream_start_required' }));
    } else {
      await consume(stop);
      expect(viewer.emit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, expect.objectContaining({ error: 'live_stream_start_required' }));
    }
  });

  it.each(['local', 'cluster'] as const)('stops only the revoked guest personal stream through the existing %s Machine access-loss event', async origin => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const { eventRouter } = await import('@/app/events/eventRouter');
    const delivered: Array<{ room: string; payload: unknown }> = [];
    const source = createFakeSocket({ id: 'revocation-source', data: { clientType: 'machine-scoped',
      machineId: 'machine-source', verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID } });
    const viewer = createFakeSocket({ id: 'revocation-viewer', data: { clientType: 'user-scoped' } });
    const context = {
      io: { to: (room: string) => ({ emit: (_event: string, payload: unknown) => delivered.push({ room, payload }) }) },
      resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
      serverRoutedLiveStreamEnabled: true, relayCaps: { ...relayCaps, maxTotalBytes: 1_000,
        maxConcurrentStreamsPerSocket: 2, maxConcurrentStreamsPerMachine: 2 }, relayAuthorizationTrustRoots,
      verifyViewerSocketOwnership: async () => true, nowMs: () => 1_000,
    };
    machineLiveStreamRelayHandler('user-1', source as unknown as LiveStreamRelaySocket, context);
    machineLiveStreamRelayHandler('guest-1', viewer as unknown as LiveStreamRelaySocket, context);
    const produce = getSocketHandler(source, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    await produce(personalViewerStartMessage(viewer.id));
    await produce(personalViewerStartMessage('other-guest-viewer', {}, { viewerAccountId: 'guest-2' }, 'stream_other_guest'));
    expect(source.emit).not.toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, expect.anything());
    eventRouter.receiveMachineAccessLoss({ accountId: 'unrelated-account', machineId: 'machine-source' });
    eventRouter.receiveMachineAccessLoss({ accountId: 'guest-1', machineId: 'unrelated-machine' });
    expect(delivered).toEqual([]);
    if (origin === 'local') {
      eventRouter.disconnectMachineAndSessionSockets({ accountId: 'guest-1', machineId: 'machine-source', sessionBindings: [] });
    } else {
      eventRouter.receiveMachineAccessLoss({ accountId: 'guest-1', machineId: 'machine-source' });
    }
    const stopped = expect.objectContaining({ message: { kind: 'control', control: expect.objectContaining({
      streamId: 'stream_personal', kind: 'stop', reasonCode: 'machine_unavailable',
    }) } });
    expect(delivered).toEqual(expect.arrayContaining([
      { room: viewer.id, payload: stopped },
      { room: getMachineInstallationSocketRoom('user-1', 'machine-source', TEST_MACHINE_INSTALLATION_ID), payload: stopped },
    ]));
    expect(delivered).toHaveLength(2);
    delivered.length = 0;
    const envelope = { v: 1, sourceMachineId: 'machine-source', targetMachineId: 'machine-source', viewerSocketId: viewer.id };
    await produce({ ...envelope, message: { kind: 'frame', frame: frame({ streamId: 'stream_personal' }) } });
    expect(source.emit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, expect.objectContaining({ error: 'live_stream_start_required' }));
    await getSocketHandler(viewer, MACHINE_LIVE_STREAM_SOCKET_EVENT)({ ...envelope,
      message: { kind: 'control', control: { v: 1, streamId: 'stream_personal', kind: 'ack', nextSequence: 2 } } });
    expect(viewer.emit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, expect.objectContaining({ error: 'live_stream_start_required' }));
    await produce({ ...envelope, viewerSocketId: 'other-guest-viewer', message: { kind: 'frame', frame: frame({ streamId: 'stream_other_guest' }) } });
    expect(delivered).toEqual([{ room: 'other-guest-viewer', payload: expect.objectContaining({ message: { kind: 'frame', frame: expect.objectContaining({ streamId: 'stream_other_guest' }) } }) }]);
  });

  it('cancels only the revoked guest admission when access is lost during viewer ownership verification', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const { eventRouter } = await import('@/app/events/eventRouter');
    const delivered: Array<{ room: string; payload: unknown }> = [];
    const source = createFakeSocket({ id: 'pending-revocation-source', data: { clientType: 'machine-scoped',
      machineId: 'machine-source', verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID } });
    let releaseOwnership!: (owned: boolean) => void;
    const ownership = new Promise<boolean>(resolve => { releaseOwnership = resolve; });
    let ownershipChecks = 0;
    let enteredOwnership!: () => void;
    const bothOwnershipChecksEntered = new Promise<void>(resolve => { enteredOwnership = resolve; });
    machineLiveStreamRelayHandler('user-1', source as unknown as LiveStreamRelaySocket, {
      io: { to: (room: string) => ({ emit: (_event: string, payload: unknown) => delivered.push({ room, payload }) }) },
      resolveAccountEncryptionMode: async () => 'plain', serverRoutedLiveStreamEnabled: true,
      relayCaps: { ...relayCaps, maxTotalBytes: 1_000, maxConcurrentStreamsPerSocket: 2, maxConcurrentStreamsPerMachine: 2 },
      relayAuthorizationTrustRoots, nowMs: () => 1_000,
      verifyViewerSocketOwnership: () => {
        if (++ownershipChecks === 2) enteredOwnership();
        return ownership;
      },
    });
    const produce = getSocketHandler(source, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    const revokedStart = produce(personalViewerStartMessage('pending-revoked-viewer'));
    const otherStart = produce(personalViewerStartMessage('pending-other-viewer', {}, { viewerAccountId: 'guest-2' }, 'stream_other_guest'));
    await bothOwnershipChecksEntered;
    eventRouter.disconnectMachineAndSessionSockets({ accountId: 'guest-1', machineId: 'machine-source', sessionBindings: [] });
    releaseOwnership(true);
    await Promise.all([revokedStart, otherStart]);
    const envelope = { v: 1, sourceMachineId: 'machine-source', targetMachineId: 'machine-source' };
    await produce({ ...envelope, viewerSocketId: 'pending-revoked-viewer',
      message: { kind: 'frame', frame: frame({ streamId: 'stream_personal' }) } });
    expect(delivered).toEqual([{ room: 'pending-revoked-viewer', payload: expect.objectContaining({ message: {
      kind: 'start_response', startResponse: { v: 1, streamId: 'stream_personal', accepted: false,
        routeKind: 'server_relay', disabledReason: 'machine_unavailable' },
    } }) }]);
    delivered.length = 0;
    expect(source.emit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, expect.objectContaining({ error: 'machine_unavailable' }));
    expect(source.emit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, expect.objectContaining({ error: 'live_stream_start_required' }));
    expect(source.emit).toHaveBeenCalledWith(MACHINE_LIVE_STREAM_SOCKET_EVENT, expect.objectContaining({
      viewerSocketId: 'pending-revoked-viewer', message: { kind: 'control', control: {
        v: 1, streamId: 'stream_personal', kind: 'stop', reasonCode: 'machine_unavailable',
      } },
    }));
    await produce({ ...envelope, viewerSocketId: 'pending-other-viewer',
      message: { kind: 'frame', frame: frame({ streamId: 'stream_other_guest' }) } });
    expect(delivered).toEqual([{ room: 'pending-other-viewer', payload: expect.objectContaining({ message: {
      kind: 'frame', frame: expect.objectContaining({ streamId: 'stream_other_guest' }),
    } }) }]);
  });

  it.each(['installation', 'signature', 'viewer-ownership'] as const)('refuses a personal grant with invalid %s before relay admission', async refusal => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const source = createFakeSocket({ id: 'personal-source', data: { clientType: 'machine-scoped',
      machineId: 'machine-source', verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID } });
    const emit = vi.fn();
    machineLiveStreamRelayHandler('user-1', source as unknown as LiveStreamRelaySocket, {
      io: { to: () => ({ emit }) }, resolveAccountEncryptionMode: async () => 'plain',
      serverRoutedLiveStreamEnabled: true, relayCaps: { ...relayCaps, maxTotalBytes: 1_000 }, relayAuthorizationTrustRoots,
      verifyViewerSocketOwnership: async ({ accountId }) => accountId === 'guest-1', nowMs: () => 1_000,
    });
    const start = personalViewerStartMessage('personal-viewer', {}, {
      ...(refusal === 'installation' ? { sourceMachineInstallationId: 'other-installation' } : {}),
      ...(refusal === 'viewer-ownership' ? { viewerAccountId: 'other-account' } : {}),
    });
    if (refusal === 'signature') {
      const signature = start.message.startRequest.authorization.signature;
      signature.valueBase64Url = `${signature.valueBase64Url[0] === 'A' ? 'B' : 'A'}${signature.valueBase64Url.slice(1)}`;
    }
    await getSocketHandler(source, MACHINE_LIVE_STREAM_SOCKET_EVENT)(start);
    expect(source.emit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, expect.objectContaining({
      error: refusal === 'installation' ? 'machine_unavailable' : refusal === 'signature' ? 'live_stream_authorization_bad_signature' : 'viewer_socket_not_owned',
    }));
    expect(source.emit).toHaveBeenCalledWith(MACHINE_LIVE_STREAM_SOCKET_EVENT, expect.objectContaining({
      message: { kind: 'control', control: { v: 1, streamId: 'stream_personal', kind: 'stop',
        reasonCode: refusal === 'installation' ? 'machine_unavailable' : refusal === 'signature'
          ? 'live_stream_authorization_bad_signature' : 'viewer_socket_not_owned' } },
    }));
    if (refusal === 'installation') expect(emit).toHaveBeenCalledWith(MACHINE_LIVE_STREAM_SOCKET_EVENT,
      expect.objectContaining({ viewerSocketId: 'personal-viewer', message: {
        kind: 'start_response', startResponse: { v: 1, streamId: 'stream_personal', accepted: false,
          routeKind: 'server_relay', disabledReason: 'machine_unavailable' },
      } }));
    else expect(emit).not.toHaveBeenCalled();
  });

  it('forwards only admitted viewer acknowledgements to wake the source capture', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const delivered: Array<{ room: string; payload: unknown }> = [];
    const source = createFakeSocket({ id: 'source-socket', data: { clientType: 'machine-scoped',
      verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID, machineId: 'machine-source' } });
    const viewer = createFakeSocket({ id: 'viewer-socket-1', data: { clientType: 'user-scoped' } });
    const otherViewer = createFakeSocket({ id: 'other-viewer', data: { clientType: 'user-scoped' } });
    const context = {
      io: { to: (room: string) => ({ emit: (_event: string, payload: unknown) => delivered.push({ room, payload }) }) },
      resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
      serverRoutedLiveStreamEnabled: true, relayCaps, relayAuthorizationTrustRoots,
      verifyViewerSocketOwnership: verifyUserOneViewerSocketOwnership, nowMs: () => 1_000,
    };
    for (const socket of [source, viewer, otherViewer]) {
      machineLiveStreamRelayHandler('user-1', socket as unknown as LiveStreamRelaySocket, context);
    }
    await getSocketHandler(source, MACHINE_LIVE_STREAM_SOCKET_EVENT)(viewerStartMessage(viewer.id));
    await getSocketHandler(source, MACHINE_LIVE_STREAM_SOCKET_EVENT)({ v: 1,
      sourceMachineId: 'machine-source', targetMachineId: 'machine-target', viewerSocketId: viewer.id,
      message: { kind: 'frame', frame: frame() } });
    delivered.length = 0;
    const ack = { v: 1, sourceMachineId: 'machine-source', targetMachineId: 'machine-target', viewerSocketId: viewer.id,
      message: { kind: 'control', control: { v: 1, streamId: 'stream_1', kind: 'ack', nextSequence: 2 } } } as const;
    await getSocketHandler(otherViewer, MACHINE_LIVE_STREAM_SOCKET_EVENT)(ack);
    expect(delivered).toEqual([]);
    await getSocketHandler(viewer, MACHINE_LIVE_STREAM_SOCKET_EVENT)(ack);
    expect(delivered).toEqual([{ room: getMachineInstallationSocketRoom('user-1', 'machine-source', TEST_MACHINE_INSTALLATION_ID), payload: ack }]);
    delivered.length = 0;
    await getSocketHandler(viewer, MACHINE_LIVE_STREAM_SOCKET_EVENT)({ ...ack,
      message: { kind: 'control', control: { ...ack.message.control, nextSequence: 1 } } });
    expect(delivered).toEqual([]);
    const zeroWindow = { ...ack, message: { kind: 'control', control: { ...ack.message.control, windowFrames: 0, windowBytes: 0 } } } as const;
    await getSocketHandler(viewer, MACHINE_LIVE_STREAM_SOCKET_EVENT)(zeroWindow);
    expect(delivered).toEqual([{ room: getMachineInstallationSocketRoom('user-1', 'machine-source', TEST_MACHINE_INSTALLATION_ID), payload: zeroWindow }]);
  });

  it('delivers the next frame and stops capture when viewer and source use different Redis replicas', async () => {
    const sourceReplica = await import('./machineLiveStreamRelayHandler');
    // Keep admitted streams and pending starts replica-local.
    const replicaModule = './machineLiveStreamRelayHandler.ts?viewer-replica';
    const viewerReplica =
      await import(/* @vite-ignore */ replicaModule) as typeof import('./machineLiveStreamRelayHandler');
    const cluster = await startRedisAdapterRecoveryCluster();
    const [sourceNode, viewerNode] = cluster.nodes;
    const context = {
      resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
      serverRoutedLiveStreamEnabled: true, relayCaps, relayAuthorizationTrustRoots,
      nowMs: () => 1_000, relayWindowFrames: 1,
    };
    const sourceRoom = getMachineInstallationSocketRoom('user-1', 'machine-source', TEST_MACHINE_INSTALLATION_ID);
    sourceReplica.registerMachineLiveStreamRelayViewerControls(sourceNode!.io, context);
    const forwardViewerControl = viewerReplica.registerMachineLiveStreamRelayViewerControls(viewerNode!.io, context);
    sourceNode!.io.on('connection', socket => {
      Object.assign(socket.data, { userId: 'user-1', clientType: 'machine-scoped', machineId: 'machine-source',
        verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID });
      void socket.join(sourceRoom);
      sourceReplica.machineLiveStreamRelayHandler('user-1', socket, { ...context, io: sourceNode!.io,
        verifyViewerSocketOwnership: createPeerMediationViewerSocketOwnershipVerifier(sourceNode!.io) });
    });
    viewerNode!.io.on('connection', socket => {
      Object.assign(socket.data, { userId: 'user-1', clientType: 'user-scoped' });
      viewerReplica.machineLiveStreamRelayHandler('user-1', socket, { ...context, io: viewerNode!.io, forwardViewerControl });
    });
    const connect = (port: number) => createClient(`http://127.0.0.1:${port}`, {
      path: '/v1/updates', transports: ['websocket'], reconnection: false,
    });
    const source = connect(sourceNode!.port);
    const viewer = connect(viewerNode!.port);
    const received = (socket: ClientSocket, predicate: (envelope: MachineLiveStreamRelayEnvelope) => boolean) =>
      new Promise<MachineLiveStreamRelayEnvelope>(resolve => {
        const listener = (envelope: MachineLiveStreamRelayEnvelope) => {
          if (!predicate(envelope)) return;
          socket.off(MACHINE_LIVE_STREAM_SOCKET_EVENT, listener);
          resolve(envelope);
        };
        socket.on(MACHINE_LIVE_STREAM_SOCKET_EVENT, listener);
      });
    try {
      await Promise.all([source, viewer].map(socket => new Promise<void>((resolve, reject) => {
        socket.once('connect', resolve);
        socket.once('connect_error', reject);
      })));
      const start = viewerStartMessage(viewer.id!);
      const envelope = { v: 1, sourceMachineId: start.sourceMachineId, targetMachineId: start.targetMachineId,
        viewerSocketId: start.viewerSocketId };
      const sendFrame = (sequence: number) => source.emit(MACHINE_LIVE_STREAM_SOCKET_EVENT, {
        ...envelope, message: { kind: 'frame', frame: frame({ sequence }) },
      });
      const first = received(viewer, payload => payload.message.kind === 'frame');
      const sourceError = new Promise<unknown>(resolve => source.once(SOCKET_RPC_EVENTS.ERROR, resolve));
      source.emit(MACHINE_LIVE_STREAM_SOCKET_EVENT, start);
      sendFrame(1);
      sendFrame(2);
      expect(await Promise.race([first, sourceError])).toMatchObject({ message: { kind: 'frame', frame: { sequence: 1 } } });
      const next = received(viewer, payload => payload.message.kind === 'frame');
      const ack = received(source, payload => payload.message.kind === 'control' && payload.message.control.kind === 'ack');
      const error = new Promise<unknown>(resolve => viewer.once(SOCKET_RPC_EVENTS.ERROR, resolve));
      viewer.emit(MACHINE_LIVE_STREAM_SOCKET_EVENT, { ...envelope,
        message: { kind: 'control', control: { v: 1, streamId: 'stream_1', kind: 'ack', nextSequence: 2 } } });
      expect(await Promise.race([Promise.all([ack, next]), error])).toEqual([
        expect.objectContaining({ message: { kind: 'control', control: { v: 1, streamId: 'stream_1', kind: 'ack', nextSequence: 2 } } }),
        expect.objectContaining({ message: expect.objectContaining({ kind: 'frame', frame: expect.objectContaining({ sequence: 2 }) }) }),
      ]);
      const stopped = received(source, payload => payload.message.kind === 'control' && payload.message.control.kind === 'stop');
      const rejectedFrame = new Promise<unknown>(resolve => source.once(SOCKET_RPC_EVENTS.ERROR, resolve));
      viewer.emit(MACHINE_LIVE_STREAM_SOCKET_EVENT, { ...envelope,
        message: { kind: 'control', control: { v: 1, streamId: 'stream_1', kind: 'stop' } } });
      await stopped;
      sendFrame(3);
      expect(await rejectedFrame).toMatchObject({ error: 'live_stream_start_required' });
    } finally {
      viewer.close();
      source.close();
      await cluster.close();
    }
  });

  it('preserves frame, ACK and stop order while start admission awaits viewer ownership', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const delivered: Array<{ room: string; payload: unknown }> = [];
    const socket = createFakeSocket({ emit: vi.fn(), id: 'source-socket' });
    socket.data = { clientType: 'machine-scoped', verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
 machineId: 'machine-source' };
    let releaseOwnership!: (owned: boolean) => void;
    const ownership = new Promise<boolean>((resolve) => { releaseOwnership = resolve; });
    const viewer = createFakeSocket({ id: 'viewer-socket-1' });
    viewer.data = { clientType: 'user-scoped' };
    const ctx = {
      io: { to: (room: string) => ({ emit: (_event: string, payload: unknown) => delivered.push({ room, payload }) }) },
      resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
      serverRoutedLiveStreamEnabled: true, relayCaps, relayAuthorizationTrustRoots,
      verifyViewerSocketOwnership: () => ownership, nowMs: () => 1_000,
    };
    machineLiveStreamRelayHandler('user-1', socket as unknown as LiveStreamRelaySocket, ctx);
    machineLiveStreamRelayHandler('user-1', viewer as unknown as LiveStreamRelaySocket, ctx);
    const handler = getSocketHandler(socket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    const start = handler(viewerStartMessage('viewer-socket-1'));
    const firstFrame = handler({ v: 1, sourceMachineId: 'machine-source', targetMachineId: 'machine-target',
      message: { kind: 'frame', frame: frame({ sequence: 9 }) },
    });
    const consume = getSocketHandler(viewer, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    const envelope = { v: 1, sourceMachineId: 'machine-source', targetMachineId: 'machine-target', viewerSocketId: viewer.id };
    const ack = consume({ ...envelope,
      message: { kind: 'control', control: { v: 1, streamId: 'stream_1', kind: 'ack', nextSequence: 10 } },
    });
    const stop = consume({ ...envelope,
      message: { kind: 'control', control: { v: 1, streamId: 'stream_1', kind: 'stop' } },
    });
    expect(delivered).toEqual([]);
    releaseOwnership(true);
    await Promise.all([start, firstFrame, ack, stop]);
    expect(delivered).toContainEqual({ room: 'viewer-socket-1', payload: expect.objectContaining({ message: {
      kind: 'frame', frame: expect.objectContaining({ sequence: 9 }),
    } }) });
    expect(delivered.flatMap(({ payload }) => {
      const message = MachineLiveStreamRelayEnvelopeV1Schema.parse(payload).message;
      if (message.kind === 'frame') return ['frame'];
      if (message.kind === 'control' && (message.control.kind === 'ack' || message.control.kind === 'stop')) return [message.control.kind];
      return [];
    })).toEqual(['frame', 'ack', 'stop']);
    expect(viewer.emit).not.toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, expect.anything());
  });

  it('forwards admitted arrivals without a serial admission microtask and applies renewal before the next frame', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const emit = vi.fn();
    const source = createFakeSocket({ id: 'inline-source' });
    source.data = { clientType: 'machine-scoped', verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
      machineId: 'machine-source' };
    const viewer = createFakeSocket({ id: 'viewer-socket-1' });
    viewer.data = { clientType: 'user-scoped' };
    let nowMs = 1_000;
    const caps = { maxTotalBytes: 1_000 };
    const ctx = { io: { to: () => ({ emit }) },
      resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
      serverRoutedLiveStreamEnabled: true, relayCaps: { ...relayCaps, ...caps }, relayAuthorizationTrustRoots,
      verifyViewerSocketOwnership: verifyUserOneViewerSocketOwnership, nowMs: () => nowMs };
    machineLiveStreamRelayHandler('user-1', source as unknown as LiveStreamRelaySocket, ctx);
    machineLiveStreamRelayHandler('user-1', viewer as unknown as LiveStreamRelaySocket, ctx);
    const produce = getSocketHandler(source, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    const consume = getSocketHandler(viewer, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    await produce(viewerStartMessage(viewer.id, 'stream_1', caps, { exp: 1_500 }));
    const renewed = viewerStartMessage(viewer.id, 'stream_1', caps, { exp: 3_000 });
    const operations = [consume({ ...renewed,
      message: { kind: 'renew', startRequest: renewed.message.startRequest },
    })];
    nowMs = 1_600;
    for (const sequence of [1, 2, 3]) operations.push(produce({
      v: 1, sourceMachineId: 'machine-source', targetMachineId: 'machine-target',
      message: { kind: 'frame', frame: frame({ sequence, payloadKind: 'metadata' }) },
    }));
    // This counts queued work at the transport effect: already-admitted arrivals
    // finish before yielding, rather than allocating a serial admission per message.
    expect(emittedFrames(emit).map(value => value.sequence)).toEqual([1, 2, 3]);
    await Promise.all(operations);
    expect(source.emit).not.toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, expect.anything());
  });

  it('enforces explicit concurrency limits after the Account mode lookup resolves', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const sourceEmit = vi.fn();
    const socket = createFakeSocket({ emit: sourceEmit, id: 'source-socket' });
    socket.data = { clientType: 'machine-scoped', verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
 machineId: 'machine-source' };
    let releaseMode!: (mode: 'plain') => void;
    const mode = new Promise<'plain'>((resolve) => { releaseMode = resolve; });
    machineLiveStreamRelayHandler('user-1', socket as unknown as LiveStreamRelaySocket, {
      io: { to: () => ({ emit: vi.fn() }) }, resolveAccountEncryptionMode: () => mode,
      serverRoutedLiveStreamEnabled: true, relayCaps, relayAuthorizationTrustRoots,
      verifyViewerSocketOwnership: verifyUserOneViewerSocketOwnership, nowMs: () => 1_000,
    });
    const handler = getSocketHandler(socket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    const first = handler(viewerStartMessage('viewer-socket-1', 'stream_1'));
    const second = handler(viewerStartMessage('viewer-socket-1', 'stream_2'));
    releaseMode('plain');
    await Promise.all([first, second]);
    expect(sourceEmit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, {
      type: 'machine-live-stream', error: 'max_concurrent_streams_per_socket_exceeded',
    });
  });

  it('does not consume relay admission when the producer disconnects during Account mode lookup', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const delivered: Array<{ room: string; payload: unknown }> = [];
    const source = createFakeSocket({ emit: vi.fn(), id: 'source-socket' });
    source.data = { clientType: 'machine-scoped', verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
 machineId: 'machine-source' };
    const reconnected = createFakeSocket({ emit: vi.fn(), id: 'reconnected-source-socket' });
    reconnected.data = { clientType: 'machine-scoped', verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
 machineId: 'machine-source' };
    let releaseMode!: (mode: 'plain') => void;
    const mode = new Promise<'plain'>((resolve) => { releaseMode = resolve; });
    const ctx = {
      io: { to: (room: string) => ({ emit: (_event: string, payload: unknown) => delivered.push({ room, payload }) }) },
      resolveAccountEncryptionMode: () => mode, serverRoutedLiveStreamEnabled: true, relayCaps,
      relayAuthorizationTrustRoots, verifyViewerSocketOwnership: verifyUserOneViewerSocketOwnership, nowMs: () => 1_000,
    };
    machineLiveStreamRelayHandler('user-1', source as unknown as LiveStreamRelaySocket, ctx);
    const admitting = getSocketHandler(source, MACHINE_LIVE_STREAM_SOCKET_EVENT)(viewerStartMessage('viewer-socket-1', 'stream_1'));
    getSocketHandler(source, 'disconnect')();
    releaseMode('plain');
    await admitting;
    machineLiveStreamRelayHandler('user-1', reconnected as unknown as LiveStreamRelaySocket, ctx);
    const handler = getSocketHandler(reconnected, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    await handler(viewerStartMessage('viewer-socket-1', 'stream_2'));
    await handler({ v: 1, sourceMachineId: 'machine-source', targetMachineId: 'machine-target',
      message: { kind: 'frame', frame: frame({ streamId: 'stream_2' }) },
    });
    expect(delivered).toContainEqual({ room: 'viewer-socket-1', payload: expect.objectContaining({ message: {
      kind: 'frame', frame: expect.objectContaining({ streamId: 'stream_2' }),
    } }) });
  });

  it('delivers a terminal source result received while its start admission is pending', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const delivered: Array<{ room: string; payload: unknown }> = [];
    const socket = createFakeSocket({ emit: vi.fn(), id: 'source-socket' });
    socket.data = { clientType: 'machine-scoped', verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
 machineId: 'machine-source' };
    let releaseMode!: (mode: 'plain') => void;
    const mode = new Promise<'plain'>((resolve) => { releaseMode = resolve; });
    machineLiveStreamRelayHandler('user-1', socket as unknown as LiveStreamRelaySocket, {
      io: { to: (room: string) => ({ emit: (_event: string, payload: unknown) => delivered.push({ room, payload }) }) },
      resolveAccountEncryptionMode: () => mode, serverRoutedLiveStreamEnabled: true,
      relayCaps, relayAuthorizationTrustRoots,
      verifyViewerSocketOwnership: verifyUserOneViewerSocketOwnership, nowMs: () => 1_000,
    });
    const handler = getSocketHandler(socket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    const admitting = handler(viewerStartMessage('viewer-socket-1'));
    const receipt = { v: 1, id: PEER_MEDIATION_RECEIPTS.streamPaused, streamId: 'stream_1',
      routeKind: 'server_relay', flowKind: 'live_stream', reasonCode: 'capture_failed', terminal: true };
    const ending = handler({ v: 1, sourceMachineId: 'machine-source', targetMachineId: 'machine-target',
      message: { kind: 'receipt', receipt },
    });
    releaseMode('plain');
    await Promise.all([admitting, ending]);
    expect(delivered).toContainEqual({ room: 'viewer-socket-1', payload: expect.objectContaining({
      message: { kind: 'receipt', receipt },
    }) });
  });

  it.each([
    { consumer: 'viewer', origin: 'consumer' },
    { consumer: 'viewer', origin: 'source' },
    { consumer: 'machine', origin: 'consumer' },
    { consumer: 'machine', origin: 'source' },
  ] as const)('honors a $origin stop for a $consumer consumer while start admission is pending', async ({ consumer, origin }) => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const delivered: Array<{ room: string; payload: unknown }> = [];
    const source = createFakeSocket({ emit: vi.fn(), id: 'source-socket' });
    source.data = { clientType: 'machine-scoped', verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
 machineId: 'machine-source' };
    const target = createFakeSocket({ emit: vi.fn(), id: consumer === 'viewer' ? 'viewer-socket-1' : 'target-socket' });
    target.data = consumer === 'viewer' ? { clientType: 'user-scoped' }
      : { clientType: 'machine-scoped', machineId: 'machine-target', verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID };
    let releaseMode!: (mode: 'plain') => void;
    const mode = new Promise<'plain'>((resolve) => { releaseMode = resolve; });
    const ctx = {
      io: { to: (room: string) => ({ emit: (_event: string, payload: unknown) => delivered.push({ room, payload }) }) },
      resolveAccountEncryptionMode: () => mode, serverRoutedLiveStreamEnabled: true, relayCaps,
      relayAuthorizationTrustRoots, verifyViewerSocketOwnership: verifyUserOneViewerSocketOwnership, nowMs: () => 1_000,
    };
    machineLiveStreamRelayHandler('user-1', source as unknown as LiveStreamRelaySocket, ctx);
    machineLiveStreamRelayHandler('user-1', target as unknown as LiveStreamRelaySocket, ctx);
    const produce = getSocketHandler(source, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    const admitting = produce(consumer === 'viewer' ? viewerStartMessage(target.id) : startMessage());
    const stopping = getSocketHandler(origin === 'consumer' ? target : source, MACHINE_LIVE_STREAM_SOCKET_EVENT)({
      v: 1, sourceMachineId: 'machine-source', targetMachineId: 'machine-target',
      ...(consumer === 'viewer' ? { viewerSocketId: target.id } : {}),
      message: { kind: 'control', control: { v: 1, streamId: 'stream_1', kind: 'stop', reasonCode: 'stream_stopped' } },
    });
    releaseMode('plain');
    await Promise.all([admitting, stopping]);
    await produce({ v: 1, sourceMachineId: 'machine-source', targetMachineId: 'machine-target',
      message: { kind: 'frame', frame: frame() },
    });
    const recipientRoom = origin === 'consumer'
      ? getMachineInstallationSocketRoom('user-1', 'machine-source', TEST_MACHINE_INSTALLATION_ID)
      : consumer === 'viewer' ? target.id : getMachineInstallationSocketRoom('user-1', 'machine-target', TEST_MACHINE_INSTALLATION_ID);
    expect(delivered).toContainEqual({ room: recipientRoom, payload: expect.objectContaining({ message: {
      kind: 'control', control: expect.objectContaining({ kind: 'stop', reasonCode: 'stream_stopped' }),
    } }) });
    expect(delivered.some(({ payload }) => (payload as { message: { kind: string } }).message.kind === 'frame')).toBe(false);
  });

  it('stops both endpoints when a frame arrives after the signed grant expires', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const delivered: Array<{ room: string; payload: unknown }> = [];
    const socket = createFakeSocket({ emit: vi.fn(), id: 'source-socket' });
    socket.data = { clientType: 'machine-scoped', verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
 machineId: 'machine-source' };
    let nowMs = 1_000;
    machineLiveStreamRelayHandler('user-1', socket as unknown as LiveStreamRelaySocket, {
      io: { to: (room: string) => ({ emit: (_event: string, payload: unknown) => delivered.push({ room, payload }) }) },
      resolveAccountEncryptionMode: async () => 'plain',
      serverRoutedLiveStreamEnabled: true, relayCaps, relayAuthorizationTrustRoots,
      verifyViewerSocketOwnership: verifyUserOneViewerSocketOwnership, nowMs: () => nowMs,
    });
    const handler = getSocketHandler(socket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    await handler(viewerStartMessage('viewer-socket-1'));
    nowMs = 61_000;
    await handler({ v: 1, sourceMachineId: 'machine-source', targetMachineId: 'machine-target',
      message: { kind: 'frame', frame: frame() },
    });
    expect(delivered).toEqual(expect.arrayContaining([
      { room: 'viewer-socket-1', payload: expect.objectContaining({
        message: { kind: 'control', control: { v: 1, streamId: 'stream_1', kind: 'stop', reasonCode: 'live_stream_authorization_expired' } },
      }) },
      { room: 'machine:machine-source:user-1:installation:test-machine-installation', payload: expect.objectContaining({
        message: { kind: 'control', control: { v: 1, streamId: 'stream_1', kind: 'stop', reasonCode: 'live_stream_authorization_expired' } },
      }) },
    ]));
  });

  it.each(['before', 'during'] as const)('settles both endpoints when a signed grant expires %s the Account-mode read', async timing => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const emit = vi.fn();
    const delivered: Array<{ room: string; payload: unknown }> = [];
    const socket = createFakeSocket({ emit, id: 'source-socket' });
    socket.data = { clientType: 'machine-scoped', verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
 machineId: 'machine-source' };
    let nowMs = timing === 'before' ? 61_000 : 1_000;
    let releaseMode!: (mode: 'plain') => void;
    const mode = new Promise<'plain'>((resolve) => { releaseMode = resolve; });
    let enteredMode!: () => void;
    const modeRead = new Promise<void>((resolve) => { enteredMode = resolve; });
    machineLiveStreamRelayHandler('user-1', socket as unknown as LiveStreamRelaySocket, {
      io: { to: (room: string) => ({ emit: (_event: string, payload: unknown) => delivered.push({ room, payload }) }) },
      resolveAccountEncryptionMode: () => { enteredMode(); return mode; },
      serverRoutedLiveStreamEnabled: true, relayCaps, relayAuthorizationTrustRoots,
      verifyViewerSocketOwnership: verifyUserOneViewerSocketOwnership, nowMs: () => nowMs,
    });
    const handler = getSocketHandler(socket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    const admitting = handler(viewerStartMessage('viewer-socket-1'));
    if (timing === 'during') await modeRead;
    nowMs = 61_000;
    releaseMode('plain');
    await admitting;
    expect(emit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, {
      type: 'machine-live-stream', error: 'live_stream_authorization_expired',
    });
    expect(emit).toHaveBeenCalledWith(MACHINE_LIVE_STREAM_SOCKET_EVENT, expect.objectContaining({
      viewerSocketId: 'viewer-socket-1', message: { kind: 'control', control: {
        v: 1, streamId: 'stream_1', kind: 'stop', reasonCode: 'live_stream_authorization_expired',
      } },
    }));
    expect(delivered).toEqual([{ room: 'viewer-socket-1', payload: {
      v: 1, sourceMachineId: 'machine-source', targetMachineId: 'machine-target',
      viewerSocketId: 'viewer-socket-1', message: { kind: 'start_response', startResponse: {
        v: 1, streamId: 'stream_1', accepted: false, routeKind: 'server_relay',
        disabledReason: 'live_stream_authorization_expired',
      } },
    } }]);
    // An expired admission must not own state; a subsequent frame requires a fresh start.
    emit.mockClear();
    await handler({ v: 1, sourceMachineId: 'machine-source', targetMachineId: 'machine-target',
      message: { kind: 'frame', frame: frame() },
    });
    expect(emit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, {
      type: 'machine-live-stream', error: 'live_stream_start_required',
    });
  });

  it.each([PEER_MEDIATION_RECEIPTS.streamPaused, PEER_MEDIATION_RECEIPTS.streamBandwidthCapped])(
    'delivers terminal source receipt %s to the minted viewer and releases relay admission',
    async (id) => {
      const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
      const delivered: Array<{ room: string; payload: unknown }> = [];
      const socket = createFakeSocket({ emit: vi.fn(), id: 'source-socket' });
      socket.data = { clientType: 'machine-scoped', verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
 machineId: 'machine-source' };
      machineLiveStreamRelayHandler('user-1', socket as unknown as LiveStreamRelaySocket, {
        io: { to: (room: string) => ({ emit: (_event: string, payload: unknown) => delivered.push({ room, payload }) }) },
        resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
        serverRoutedLiveStreamEnabled: true,
        relayCaps,
        relayAuthorizationTrustRoots,
        verifyViewerSocketOwnership: verifyUserOneViewerSocketOwnership,
        nowMs: () => 1_000,
      });
      const handler = getSocketHandler(socket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
      await handler(viewerStartMessage('viewer-socket-1'));
      const receipt = { v: 1, id, streamId: 'stream_1', routeKind: 'server_relay', flowKind: 'live_stream', reasonCode: 'capture_failed', terminal: true };
      await handler({
        v: 1, sourceMachineId: 'machine-source', targetMachineId: 'machine-target',
        viewerSocketId: 'self-asserted-viewer', message: { kind: 'receipt', receipt },
      });
      expect(delivered).toContainEqual({ room: 'viewer-socket-1', payload: {
        v: 1, sourceMachineId: 'machine-source', targetMachineId: 'machine-target',
        viewerSocketId: 'viewer-socket-1', message: { kind: 'receipt', receipt },
      } });
      await handler(viewerStartMessage('viewer-socket-1', 'stream_2'));
      await handler({ v: 1, sourceMachineId: 'machine-source', targetMachineId: 'machine-target',
        message: { kind: 'frame', frame: frame({ streamId: 'stream_2' }) },
      });
      expect(delivered).toContainEqual({ room: 'viewer-socket-1', payload: expect.objectContaining({
        message: { kind: 'frame', frame: expect.objectContaining({ streamId: 'stream_2' }) },
      }) });
    },
  );

  it('keeps viewer ACK credit at the relay and clamps it to the admitted network window', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const delivered: Array<{ room: string; payload: unknown }> = [];
    const source = createFakeSocket({ emit: vi.fn(), id: 'source-socket' });
    source.data = { clientType: 'machine-scoped', verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
 machineId: 'machine-source' };
    const viewer = createFakeSocket({ emit: vi.fn(), id: 'viewer-socket-1' });
    viewer.data = { clientType: 'user-scoped' };
    const ctx = {
      io: { to: (room: string) => ({ emit: (_event: string, payload: unknown) => delivered.push({ room, payload }) }) },
      resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
      serverRoutedLiveStreamEnabled: true, relayCaps: { ...relayCaps, maxTotalBytes: 1_000 },
      relayAuthorizationTrustRoots, verifyViewerSocketOwnership: verifyUserOneViewerSocketOwnership,
      relayWindowFrames: 1, relayWindowBytes: 3, nowMs: () => 1_000,
    };
    machineLiveStreamRelayHandler('user-1', source as unknown as LiveStreamRelaySocket, ctx);
    machineLiveStreamRelayHandler('user-1', viewer as unknown as LiveStreamRelaySocket, ctx);
    const produce = getSocketHandler(source, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    await produce(viewerStartMessage('viewer-socket-1', 'stream_1', { maxTotalBytes: 1_000 }));
    await produce({ v: 1, sourceMachineId: 'machine-source', targetMachineId: 'machine-target', message: { kind: 'frame', frame: frame() } });
    delivered.length = 0;
    await getSocketHandler(viewer, MACHINE_LIVE_STREAM_SOCKET_EVENT)({
      v: 1, sourceMachineId: 'machine-source', targetMachineId: 'machine-target', viewerSocketId: 'viewer-socket-1',
      message: { kind: 'control', control: { v: 1, streamId: 'stream_1', kind: 'ack', nextSequence: 2, windowFrames: 100, windowBytes: 1_000 } },
    });
    expect(delivered.filter(entry => entry.room === viewer.id)).toEqual([]);
    for (const sequence of [2, 3]) await produce({ v: 1, sourceMachineId: 'machine-source', targetMachineId: 'machine-target',
      message: { kind: 'frame', frame: frame({ sequence }) },
    });
    expect(delivered.filter(entry => entry.room === viewer.id)).toEqual([{ room: 'viewer-socket-1', payload: expect.objectContaining({
      message: { kind: 'frame', frame: expect.objectContaining({ sequence: 2 }) },
    }) }]);
  });

  it('renews the signed live stream without resetting credit and denies renewed resource changes', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const delivered: Array<{ room: string; payload: unknown }> = [];
    const sourceEmit = vi.fn();
    const socket = createFakeSocket({ emit: sourceEmit, id: 'source-socket' });
    socket.data = { clientType: 'machine-scoped', verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
 machineId: 'machine-source' };
    let nowMs = 1_000;
    machineLiveStreamRelayHandler('user-1', socket as unknown as LiveStreamRelaySocket, {
      io: { to: (room: string) => ({ emit: (_event: string, payload: unknown) => delivered.push({ room, payload }) }) },
      resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
      serverRoutedLiveStreamEnabled: true, relayCaps, relayAuthorizationTrustRoots,
      verifyViewerSocketOwnership: verifyUserOneViewerSocketOwnership, nowMs: () => nowMs,
    });
    const handler = getSocketHandler(socket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    await handler(viewerStartMessage('viewer-socket-1', 'stream_1', {}, { exp: 2_000 }));
    for (const [times, reasonCode] of [
      [{ exp: 1_000 }, 'live_stream_authorization_expired'],
      [{ iat: 2_000, exp: 5_000 }, 'live_stream_authorization_not_yet_valid'],
    ] as const) {
      const invalidRenewal = viewerStartMessage('viewer-socket-1', 'stream_1', {}, times);
      await handler({ ...invalidRenewal, message: { kind: 'renew', startRequest: invalidRenewal.message.startRequest } });
      expect(sourceEmit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, {
        type: 'machine-live-stream', error: reasonCode,
      });
    }
    expect(delivered).toEqual([]);
    const renewed = viewerStartMessage('viewer-socket-1', 'stream_1', {}, { iat: 1_000, exp: 5_000 });
    await handler({ ...renewed, message: { kind: 'renew', startRequest: renewed.message.startRequest } });
    expect(delivered).toContainEqual({ room: 'viewer-socket-1', payload: expect.objectContaining({ message: {
      kind: 'control', control: { v: 1, streamId: 'stream_1', kind: 'grant_expiring', expiresAtMs: 5_000 },
    } }) });
    nowMs = 2_100;
    await handler({ v: 1, sourceMachineId: 'machine-source', targetMachineId: 'machine-target',
      message: { kind: 'frame', frame: frame() },
    });
    expect(delivered).toContainEqual({ room: 'viewer-socket-1', payload: expect.objectContaining({ message: {
      kind: 'frame', frame: expect.objectContaining({ sequence: 1 }),
    } }) });
    sourceEmit.mockClear();
    const changed = viewerStartMessage('viewer-socket-1', 'stream_1', { maxTotalBytes: 7 }, { iat: 2_100, exp: 6_000 });
    await handler({ ...changed, message: { kind: 'renew', startRequest: changed.message.startRequest } });
    expect(sourceEmit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, {
      type: 'machine-live-stream', error: 'live_stream_authorization_mismatch',
    });
  });

  it('bounds the serialized frame envelope at the socket transport budget with no default lifetime cap', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const toViewer = vi.fn();
    const sourceEmit = vi.fn();
    const socket = createFakeSocket({ emit: sourceEmit, id: 'source-socket' });
    socket.data = { clientType: 'machine-scoped', verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
 machineId: 'machine-source' };
    machineLiveStreamRelayHandler('user-1', socket as unknown as LiveStreamRelaySocket, {
      io: { to: () => ({ emit: toViewer }) }, serverRoutedLiveStreamEnabled: true,
      resolveAccountEncryptionMode: async () => 'plain',
      relayCaps: {}, relayAuthorizationTrustRoots, socketMaxHttpBufferSize: 280,
      nowMs: () => 1_000,
    });
    const handler = getSocketHandler(socket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    await handler(startMessage());
    const valid = { v: 1, sourceMachineId: 'machine-source', targetMachineId: 'machine-target', message: { kind: 'frame', frame: frame() } };
    const budget = Buffer.byteLength(JSON.stringify(valid), 'utf8');
    expect(budget).toBeGreaterThan(280);
    await handler(valid);
    expect(toViewer).not.toHaveBeenCalledWith(MACHINE_LIVE_STREAM_SOCKET_EVENT, expect.objectContaining({ message: { kind: 'frame', frame: expect.anything() } }));
    expect(sourceEmit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, { type: 'machine-live-stream', error: 'socket_message_bytes_exceeded' });
  });

  it.each([
    { caps: { maxFramesPerSecond: 1 }, drainAt: 2_000, sequences: [1, 2], failure: null },
    { caps: { maxDurationMs: 500 }, drainAt: 1_501, sequences: [1], failure: 'max_duration_ms_exceeded' },
  ])('decides queued delivery budgets at forwarding ($caps)', async ({ caps, drainAt, sequences, failure }) => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const delivered: unknown[] = [];
    const source = createFakeSocket({ emit: vi.fn(), id: 'budget-source' });
    source.data = { clientType: 'machine-scoped', verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
      machineId: 'machine-source' };
    const viewer = createFakeSocket({ emit: vi.fn(), id: 'viewer-socket-1' });
    viewer.data = { clientType: 'user-scoped' };
    let nowMs = 1_000;
    const ctx = {
      io: { to: () => ({ emit: (_event: string, payload: unknown) => delivered.push(payload) }) },
      resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
      serverRoutedLiveStreamEnabled: true, relayCaps: { ...relayCaps, maxTotalBytes: 100, ...caps },
      relayAuthorizationTrustRoots, verifyViewerSocketOwnership: verifyUserOneViewerSocketOwnership,
      relayWindowFrames: 2, relayWindowBytes: 1_000, nowMs: () => nowMs,
    };
    machineLiveStreamRelayHandler('user-1', source as unknown as LiveStreamRelaySocket, ctx);
    machineLiveStreamRelayHandler('user-1', viewer as unknown as LiveStreamRelaySocket, ctx);
    const produce = getSocketHandler(source, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    const consume = getSocketHandler(viewer, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    await produce(viewerStartMessage('viewer-socket-1', 'stream_1', { maxTotalBytes: 100, ...caps }));
    for (const sequence of [1, 2]) await produce({ v: 1, sourceMachineId: 'machine-source', targetMachineId: 'machine-target',
      message: { kind: 'frame', frame: frame({ sequence }) },
    });
    nowMs = drainAt;
    await consume({ v: 1, sourceMachineId: 'machine-source', targetMachineId: 'machine-target', viewerSocketId: 'viewer-socket-1',
      message: { kind: 'control', control: { v: 1, streamId: 'stream_1', kind: 'ack', nextSequence: 2, windowFrames: 1 } },
    });
    expect(delivered.flatMap(raw => {
      const envelope = MachineLiveStreamRelayEnvelopeV1Schema.parse(raw);
      return envelope.message.kind === 'frame' ? [envelope.message.frame.sequence] : [];
    })).toEqual(sequences);
    if (failure) expect(delivered).toContainEqual(expect.objectContaining({ message: {
      kind: 'control', control: expect.objectContaining({ kind: 'stop', reasonCode: failure }),
    } }));
    else expect(source.emit).not.toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, expect.anything());
  });

  it('enforces aggregate relay caps when queued frames drain and stops both endpoints', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const delivered: Array<{ room: string; payload: unknown }> = [];
    const source = createFakeSocket({ emit: vi.fn(), id: 'source-socket' });
    source.data = { clientType: 'machine-scoped', verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
 machineId: 'machine-source' };
    const viewer = createFakeSocket({ emit: vi.fn(), id: 'viewer-socket-1' });
    viewer.data = { clientType: 'user-scoped' };
    const ctx = {
      io: { to: (room: string) => ({ emit: (_event: string, payload: unknown) => delivered.push({ room, payload }) }) },
      resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
      serverRoutedLiveStreamEnabled: true, relayCaps: { ...relayCaps, maxTotalBytes: 5 },
      relayAuthorizationTrustRoots, verifyViewerSocketOwnership: verifyUserOneViewerSocketOwnership,
      relayWindowFrames: 2, relayWindowBytes: 1_000, nowMs: () => 1_000,
    };
    machineLiveStreamRelayHandler('user-1', source as unknown as LiveStreamRelaySocket, ctx);
    machineLiveStreamRelayHandler('user-1', viewer as unknown as LiveStreamRelaySocket, ctx);
    const produce = getSocketHandler(source, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    const consume = getSocketHandler(viewer, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    await produce(viewerStartMessage('viewer-socket-1', 'stream_1', { maxTotalBytes: 5 }));
    const ack = (windowFrames: number) => ({
      v: 1, sourceMachineId: 'machine-source', targetMachineId: 'machine-target', viewerSocketId: 'viewer-socket-1',
      message: { kind: 'control', control: { v: 1, streamId: 'stream_1', kind: 'ack', nextSequence: 1, windowFrames } },
    });
    await consume(ack(0));
    for (const sequence of [1, 2]) await produce({ v: 1, sourceMachineId: 'machine-source', targetMachineId: 'machine-target',
      message: { kind: 'frame', frame: frame({ sequence }) },
    });
    delivered.length = 0;
    await consume(ack(2));
    expect(delivered).toContainEqual({ room: 'viewer-socket-1', payload: expect.objectContaining({ message: {
      kind: 'frame', frame: expect.objectContaining({ sequence: 1 }),
    } }) });
    expect(delivered).not.toContainEqual({ room: 'viewer-socket-1', payload: expect.objectContaining({ message: {
      kind: 'frame', frame: expect.objectContaining({ sequence: 2 }),
    } }) });
    for (const room of ['viewer-socket-1', 'machine:machine-source:user-1:installation:test-machine-installation']) expect(delivered).toContainEqual({ room, payload: expect.objectContaining({ message: {
      kind: 'control', control: { v: 1, streamId: 'stream_1', kind: 'stop', reasonCode: 'max_total_bytes_exceeded' },
    } }) });
  });

  it('requires admitted state without leaking a refused frame payload', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const socketEmit = vi.fn();
    // Socket.IO is a platform boundary; the server socket testkit provides the minimal real event surface.
    const socket = createFakeSocket({ emit: socketEmit, id: 'source-socket' });
    socket.data = {
      clientType: 'machine-scoped',
      verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
      machineId: 'machine-source',
    };

    machineLiveStreamRelayHandler('user-1', socket as unknown as LiveStreamRelaySocket, {
      io: { to: vi.fn() },
      resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
      serverRoutedLiveStreamEnabled: false,
      relayCaps: null,
      nowMs: () => 1_000,
    });

    const handler = getSocketHandler(socket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    await handler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      message: {
        kind: 'frame',
        frame: frame({
          payload: { t: 'plain', v: 'c2VudGluZWw=' },
          payloadSizeBytes: 8,
        }),
      },
    });

    expect(socketEmit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, {
      type: 'machine-live-stream',
      // C-SR16: the feature decision belongs to START; later frames consume state.
      error: 'live_stream_start_required',
    });
    expect(JSON.stringify(socketEmit.mock.calls)).not.toContain('c2VudGluZWw=');
    expect(JSON.stringify(socketEmit.mock.calls)).not.toContain('sentinel');
  });

  it('settles a signed viewer start when relay availability changes after the grant was minted', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const source = createFakeSocket({ id: 'disabled-source', data: { clientType: 'machine-scoped',
      verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID, machineId: 'machine-source' } });
    const delivered: Array<{ room: string; payload: unknown }> = [];
    machineLiveStreamRelayHandler('user-1', source as unknown as LiveStreamRelaySocket, {
      io: { to: (room: string) => ({ emit: (_event: string, payload: unknown) => delivered.push({ room, payload }) }) },
      resolveAccountEncryptionMode: async () => 'plain', serverRoutedLiveStreamEnabled: false,
      relayCaps: null, relayAuthorizationTrustRoots,
      verifyViewerSocketOwnership: verifyUserOneViewerSocketOwnership, nowMs: () => 1_000,
    });
    await getSocketHandler(source, MACHINE_LIVE_STREAM_SOCKET_EVENT)(viewerStartMessage('viewer-socket-1'));
    expect(source.emit).toHaveBeenCalledWith(MACHINE_LIVE_STREAM_SOCKET_EVENT, expect.objectContaining({
      message: { kind: 'control', control: { v: 1, streamId: 'stream_1', kind: 'stop',
        reasonCode: 'server_routed_live_stream_disabled' } },
    }));
    expect(delivered).toEqual([{ room: 'viewer-socket-1', payload: expect.objectContaining({
      message: { kind: 'start_response', startResponse: { v: 1, streamId: 'stream_1', accepted: false,
        routeKind: 'server_relay', disabledReason: 'server_routed_live_stream_disabled' } },
    }) }]);
  });

  it('relays stream frames under caps and emits a cap control when total bytes are exceeded', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const emit = vi.fn();
    const to = vi.fn(() => ({ emit }));
    const socketEmit = vi.fn();
    // Socket.IO is a platform boundary; the server socket testkit provides the minimal real event surface.
    const socket = createFakeSocket({ emit: socketEmit, id: 'source-socket' });
    socket.data = {
      clientType: 'machine-scoped',
      verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
      machineId: 'machine-source',
    };

    const ctx = {
      io: { to },
      resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
      serverRoutedLiveStreamEnabled: true,
      relayCaps,
      relayAuthorizationTrustRoots,
      nowMs: () => 1_000,
    };
    machineLiveStreamRelayHandler('user-1', socket as unknown as LiveStreamRelaySocket, ctx);
    const viewer = createFakeSocket({ id: 'budget-viewer' });
    viewer.data = { clientType: 'machine-scoped', verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
      machineId: 'machine-target' };
    machineLiveStreamRelayHandler('user-1', viewer as unknown as LiveStreamRelaySocket, ctx);

    const handler = getSocketHandler(socket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    await handler(startMessage());
    await handler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      message: { kind: 'frame', frame: frame({ sequence: 1, payloadSizeBytes: 4 }) },
    });
    await handler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      message: { kind: 'frame', frame: frame({ sequence: 2, payloadSizeBytes: 5 }) },
    });
    await getSocketHandler(viewer, MACHINE_LIVE_STREAM_SOCKET_EVENT)({
      v: 1, sourceMachineId: 'machine-source', targetMachineId: 'machine-target',
      message: { kind: 'control', control: { v: 1, streamId: 'stream_1', kind: 'ack', nextSequence: 2, windowFrames: 1 } },
    });

    expect(to).toHaveBeenCalledWith('machine:machine-target:user-1:installation:test-machine-installation');
    expect(emit).toHaveBeenCalledWith(MACHINE_LIVE_STREAM_SOCKET_EVENT, expect.objectContaining({
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      message: expect.objectContaining({ kind: 'frame' }),
    }));
    expect(viewer.emit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, {
      type: 'machine-live-stream',
      error: 'max_total_bytes_exceeded',
    });
    expect(emit).toHaveBeenCalledWith(MACHINE_LIVE_STREAM_SOCKET_EVENT, expect.objectContaining({
      message: expect.objectContaining({
        kind: 'control',
        control: expect.objectContaining({
          kind: 'stop',
          reasonCode: 'max_total_bytes_exceeded',
        }),
      }),
    }));
  });

  it('rejects server relay start without stream authorization', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const emit = vi.fn();
    const to = vi.fn(() => ({ emit }));
    const socketEmit = vi.fn();
    const socket = createFakeSocket({ emit: socketEmit, id: 'source-socket' });
    socket.data = {
      clientType: 'machine-scoped',
      verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
      machineId: 'machine-source',
    };

    machineLiveStreamRelayHandler('user-1', socket as unknown as LiveStreamRelaySocket, {
      io: { to },
      resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
      serverRoutedLiveStreamEnabled: true,
      relayCaps,
      relayAuthorizationTrustRoots,
      nowMs: () => 1_000,
    });

    const handler = getSocketHandler(socket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    await handler(startMessage('stream_1', null));

    expect(socketEmit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, {
      type: 'machine-live-stream',
      error: 'invalid_live_stream_payload',
    });
    expect(to).not.toHaveBeenCalledWith('machine:machine-target:user-1:installation:test-machine-installation');
  });

  it('rejects server relay authorization bound to another account', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const emit = vi.fn();
    const to = vi.fn(() => ({ emit }));
    const socketEmit = vi.fn();
    const socket = createFakeSocket({ emit: socketEmit, id: 'source-socket' });
    socket.data = {
      clientType: 'machine-scoped',
      verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
      machineId: 'machine-source',
    };

    machineLiveStreamRelayHandler('user-1', socket as unknown as LiveStreamRelaySocket, {
      io: { to },
      resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
      serverRoutedLiveStreamEnabled: true,
      relayCaps,
      relayAuthorizationTrustRoots,
      nowMs: () => 1_000,
    });

    const handler = getSocketHandler(socket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    const authorization = relayAuthorization();
    await handler(startMessage('stream_1', {
      ...authorization,
      payload: {
        ...authorization.payload,
        accountId: 'other-user',
      },
    }));

    expect(socketEmit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, {
      type: 'machine-live-stream',
      error: 'live_stream_authorization_mismatch',
    });
    expect(to).not.toHaveBeenCalledWith('machine:machine-target:user-1:installation:test-machine-installation');
  });

  it('rejects self-asserted relay authorization objects', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const emit = vi.fn();
    const to = vi.fn(() => ({ emit }));
    const socketEmit = vi.fn();
    const socket = createFakeSocket({ emit: socketEmit, id: 'source-socket' });
    socket.data = {
      clientType: 'machine-scoped',
      verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
      machineId: 'machine-source',
    };

    machineLiveStreamRelayHandler('user-1', socket as unknown as LiveStreamRelaySocket, {
      io: { to },
      resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
      serverRoutedLiveStreamEnabled: true,
      relayCaps,
      relayAuthorizationTrustRoots,
      nowMs: () => 1_000,
    });

    const handler = getSocketHandler(socket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    await handler(startMessage('stream_1', selfAssertedRelayAuthorization()));

    expect(socketEmit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, {
      type: 'machine-live-stream',
      error: 'invalid_live_stream_payload',
    });
    expect(to).not.toHaveBeenCalledWith('machine:machine-target:user-1:installation:test-machine-installation');
  });

  it('rejects forged signed relay authorization before opening relay state', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const emit = vi.fn();
    const to = vi.fn(() => ({ emit }));
    const socketEmit = vi.fn();
    const socket = createFakeSocket({ emit: socketEmit, id: 'source-socket' });
    socket.data = {
      clientType: 'machine-scoped',
      verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
      machineId: 'machine-source',
    };

    machineLiveStreamRelayHandler('user-1', socket as unknown as LiveStreamRelaySocket, {
      io: { to },
      resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
      serverRoutedLiveStreamEnabled: true,
      relayCaps,
      relayAuthorizationTrustRoots,
      nowMs: () => 1_000,
    });

    const forgedAuthorization = {
      ...relayAuthorization(),
      signature: {
        keyId: 'relay-key-1',
        alg: 'ml-dsa-65',
        valueBase64Url: Buffer.from(new Uint8Array(3309)).toString('base64url'),
      },
    } as const;
    const handler = getSocketHandler(socket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    await handler(startMessage('stream_1', forgedAuthorization));

    expect(socketEmit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, {
      type: 'machine-live-stream',
      error: 'live_stream_authorization_bad_signature',
    });
    expect(to).not.toHaveBeenCalledWith('machine:machine-target:user-1:installation:test-machine-installation');
  });

  it('rejects a viewer grant whose signed viewerSocketId payload is tampered', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const emit = vi.fn();
    const to = vi.fn(() => ({ emit }));
    const socketEmit = vi.fn();
    const socket = createFakeSocket({ emit: socketEmit, id: 'source-socket' });
    socket.data = {
      clientType: 'machine-scoped',
      verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
      machineId: 'machine-source',
    };
    const caps = liveStreamCaps({ maxTotalBytes: 1_000 });
    const authorization = viewerRelayAuthorization('viewer-socket-1', 'stream_1', caps);

    machineLiveStreamRelayHandler('user-1', socket as unknown as LiveStreamRelaySocket, {
      io: { to },
      resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
      serverRoutedLiveStreamEnabled: true,
      relayCaps: { ...relayCaps, maxTotalBytes: 1_000 },
      relayAuthorizationTrustRoots,
      verifyViewerSocketOwnership: verifyUserOneViewerSocketOwnership,
      nowMs: () => 1_000,
    });

    const handler = getSocketHandler(socket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    await handler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      viewerSocketId: 'viewer-socket-2',
      message: {
        kind: 'start',
        startRequest: {
          v: 1,
          streamId: 'stream_1',
          streamFamily: 'screen',
          routeKind: 'server_relay',
          sourceMachineId: 'machine-source',
          targetMachineId: 'machine-target',
          viewerSocketId: 'viewer-socket-2',
          ...caps,
          authorization: {
            ...authorization,
            payload: {
              ...authorization.payload,
              viewerSocketId: 'viewer-socket-2',
            },
          },
        },
      },
    });

    expect(socketEmit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, {
      type: 'machine-live-stream',
      error: 'live_stream_authorization_bad_signature',
    });
    expect(to).not.toHaveBeenCalledWith('viewer-socket-2');
  });

  it('rejects frame payloads whose advisory size understates decoded bytes', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const emit = vi.fn();
    const to = vi.fn(() => ({ emit }));
    const socketEmit = vi.fn();
    const socket = createFakeSocket({ emit: socketEmit, id: 'source-socket' });
    socket.data = {
      clientType: 'machine-scoped',
      verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
      machineId: 'machine-source',
    };

    machineLiveStreamRelayHandler('user-1', socket as unknown as LiveStreamRelaySocket, {
      io: { to },
      resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
      serverRoutedLiveStreamEnabled: true,
      relayCaps,
      relayAuthorizationTrustRoots,
      nowMs: () => 1_000,
    });

    const handler = getSocketHandler(socket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    await handler(startMessage());
    await handler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      message: {
        kind: 'frame',
        frame: frame({
          payload: { t: 'plain', v: payloadBase64ForBytes(64) },
          payloadSizeBytes: 1,
        }),
      },
    });

    expect(socketEmit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, {
      type: 'machine-live-stream',
      error: 'invalid_live_stream_payload',
    });
    expect(emit).not.toHaveBeenCalledWith(MACHINE_LIVE_STREAM_SOCKET_EVENT, expect.objectContaining({
      message: expect.objectContaining({ kind: 'frame' }),
    }));
  });

  it('emits bandwidth capped receipts when relay window pressure drops deltas', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const emit = vi.fn();
    const to = vi.fn(() => ({ emit }));
    const socketEmit = vi.fn();
    const socket = createFakeSocket({ emit: socketEmit, id: 'source-socket' });
    socket.data = {
      clientType: 'machine-scoped',
      verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
      machineId: 'machine-source',
    };
    const ctx = {
      io: { to },
      resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
      serverRoutedLiveStreamEnabled: true,
      relayCaps: {
        ...relayCaps,
        maxTotalBytes: 1_000,
      },
      relayAuthorizationTrustRoots,
      relayWindowFrames: 1,
      relayWindowBytes: 1_000,
      nowMs: () => 1_000,
    };

    machineLiveStreamRelayHandler('user-1', socket as unknown as LiveStreamRelaySocket, ctx);

    const handler = getSocketHandler(socket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    await handler(startMessage('stream_1', undefined, { maxTotalBytes: 1_000 }));
    await handler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      message: { kind: 'frame', frame: frame({ sequence: 1, payloadKind: 'image_keyframe', payloadSizeBytes: 3 }) },
    });
    await handler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      message: { kind: 'frame', frame: frame({ sequence: 2, payloadKind: 'image_delta', payloadSizeBytes: 3 }) },
    });
    await handler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      message: { kind: 'frame', frame: frame({ sequence: 3, payloadKind: 'image_keyframe', payloadSizeBytes: 3 }) },
    });

    expect(socketEmit).toHaveBeenCalledWith(MACHINE_LIVE_STREAM_SOCKET_EVENT, expect.objectContaining({
      message: expect.objectContaining({
        kind: 'receipt',
        receipt: expect.objectContaining({
          id: PEER_MEDIATION_RECEIPTS.streamBandwidthCapped,
          streamId: 'stream_1',
          routeKind: 'server_relay',
          reasonCode: 'relay_window_pressure',
          framesDropped: 1,
          bytesDropped: 3,
        }),
      }),
    }));
    expect(emittedFrames(emit).map((sentFrame) => sentFrame.sequence)).toEqual([1]);
    expect(JSON.stringify(socketEmit.mock.calls)).not.toContain('payloadBase64');
  });

  it('reports one bandwidth pressure transition until delivery recovers', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const emit = vi.fn();
    const to = vi.fn(() => ({ emit }));
    const socketEmit = vi.fn();
    const socket = createFakeSocket({ emit: socketEmit, id: 'source-socket' });
    socket.data = {
      clientType: 'machine-scoped',
      verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
      machineId: 'machine-source',
    };
    let nowMs = 1_000;
    const ctx = {
      io: { to },
      resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
      serverRoutedLiveStreamEnabled: true,
      relayCaps: {
        ...relayCaps,
        maxTotalBytes: 1_000,
      },
      relayAuthorizationTrustRoots,
      relayWindowFrames: 1,
      relayWindowBytes: 1_000,
      nowMs: () => nowMs,
    };

    machineLiveStreamRelayHandler('user-1', socket as unknown as LiveStreamRelaySocket, ctx);

    const handler = getSocketHandler(socket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    await handler(startMessage('stream_1', undefined, { maxTotalBytes: 1_000 }));
    await handler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      message: { kind: 'frame', frame: frame({ sequence: 1, payloadKind: 'image_keyframe', payloadSizeBytes: 3 }) },
    });
    await handler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      message: { kind: 'frame', frame: frame({ sequence: 2, payloadKind: 'image_keyframe', payloadSizeBytes: 3 }) },
    });
    await handler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      message: { kind: 'frame', frame: frame({ sequence: 3, payloadKind: 'image_keyframe', payloadSizeBytes: 3 }) },
    });
    nowMs = 2_000;
    await handler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      message: { kind: 'frame', frame: frame({ sequence: 4, payloadKind: 'image_keyframe', payloadSizeBytes: 3 }) },
    });

    const cappedReceipts = socketEmit.mock.calls.filter(([, payload]) =>
      JSON.stringify(payload).includes(PEER_MEDIATION_RECEIPTS.streamBandwidthCapped),
    );
    expect(cappedReceipts).toHaveLength(1);
  });

  it('drains queued relay frames only after a target ack advertises credit', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const emit = vi.fn();
    const to = vi.fn(() => ({ emit }));
    const sourceEmit = vi.fn();
    const targetEmit = vi.fn();
    const sourceSocket = createFakeSocket({ emit: sourceEmit, id: 'source-socket' });
    sourceSocket.data = {
      clientType: 'machine-scoped',
      verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
      machineId: 'machine-source',
    };
    const targetSocket = createFakeSocket({ emit: targetEmit, id: 'target-socket' });
    targetSocket.data = {
      clientType: 'machine-scoped',
      verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
      machineId: 'machine-target',
    };
    const ctx = {
      io: { to },
      resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
      serverRoutedLiveStreamEnabled: true,
      relayCaps: {
        ...relayCaps,
        maxTotalBytes: 1_000,
      },
      relayAuthorizationTrustRoots,
      relayWindowFrames: 4,
      relayWindowBytes: 1_000,
      nowMs: () => 1_000,
    };

    machineLiveStreamRelayHandler('user-1', sourceSocket as unknown as LiveStreamRelaySocket, ctx);
    machineLiveStreamRelayHandler('user-1', targetSocket as unknown as LiveStreamRelaySocket, ctx);

    const sourceHandler = getSocketHandler(sourceSocket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    await sourceHandler(startMessage('stream_1', undefined, { maxTotalBytes: 1_000 }));
    await sourceHandler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      message: { kind: 'frame', frame: frame({ sequence: 1, payloadKind: 'image_keyframe', payloadSizeBytes: 3 }) },
    });
    await sourceHandler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      message: { kind: 'frame', frame: frame({ sequence: 2, payloadKind: 'image_delta', payloadSizeBytes: 3 }) },
    });

    expect(emittedFrames(emit).map((sentFrame) => sentFrame.sequence)).toEqual([1]);

    const targetHandler = getSocketHandler(targetSocket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    await targetHandler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      message: {
        kind: 'control',
        control: {
          v: 1,
          streamId: 'stream_1',
          kind: 'ack',
          nextSequence: 2,
          windowFrames: 1,
          windowBytes: 1_000,
        },
      },
    });

    expect(emittedFrames(emit).map((sentFrame) => sentFrame.sequence)).toEqual([1, 2]);
  });

  it('routes typed sideband input control from the target machine to the source machine', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const emit = vi.fn();
    const to = vi.fn(() => ({ emit }));
    const sourceSocket = createFakeSocket({ emit: vi.fn(), id: 'source-socket' });
    sourceSocket.data = {
      clientType: 'machine-scoped',
      verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
      machineId: 'machine-source',
    };
    const targetSocket = createFakeSocket({ emit: vi.fn(), id: 'target-socket' });
    targetSocket.data = {
      clientType: 'machine-scoped',
      verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
      machineId: 'machine-target',
    };
    const ctx = {
      io: { to },
      resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
      serverRoutedLiveStreamEnabled: true,
      relayCaps: {
        ...relayCaps,
        maxTotalBytes: 1_000,
      },
      relayAuthorizationTrustRoots,
      relayWindowFrames: 4,
      relayWindowBytes: 1_000,
      nowMs: () => 1_000,
    };

    machineLiveStreamRelayHandler('user-1', sourceSocket as unknown as LiveStreamRelaySocket, ctx);
    machineLiveStreamRelayHandler('user-1', targetSocket as unknown as LiveStreamRelaySocket, ctx);

    await getSocketHandler(sourceSocket, MACHINE_LIVE_STREAM_SOCKET_EVENT)(
      startMessage('stream_1', undefined, { maxTotalBytes: 1_000 }),
    );
    await getSocketHandler(targetSocket, MACHINE_LIVE_STREAM_SOCKET_EVENT)({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      message: {
        kind: 'sideband_control',
        control: {v:1,streamId:'stream_1',payload:{t:"plain",v:{
          v: 1,
          streamId: 'stream_1',
          sourceId: 'source_1',
          eventId: 'tap_1',
          leaseId: 'lease_1',
          kind: 'tap',
          x: 0.25,
          y: 0.75,
        }}},
      },
    });

    expect(to).toHaveBeenCalledWith('machine:machine-source:user-1:installation:test-machine-installation');
    expect(emit).toHaveBeenCalledWith(MACHINE_LIVE_STREAM_SOCKET_EVENT, expect.objectContaining({
      message: expect.objectContaining({
        kind: 'sideband_control',
        control: expect.objectContaining({ payload: { t: 'plain', v: expect.objectContaining({ kind: 'tap', eventId: 'tap_1' }) } }),
      }),
    }));
  });

  it('reports live_stream_start_required for legacy target ack controls without relay state', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const emit = vi.fn();
    const to = vi.fn(() => ({ emit }));
    const targetEmit = vi.fn();
    const targetSocket = createFakeSocket({ emit: targetEmit, id: 'target-socket' });
    targetSocket.data = {
      clientType: 'machine-scoped',
      verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
      machineId: 'machine-target',
    };

    machineLiveStreamRelayHandler('user-1', targetSocket as unknown as LiveStreamRelaySocket, {
      io: { to },
      resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
      serverRoutedLiveStreamEnabled: true,
      relayCaps,
      relayAuthorizationTrustRoots,
      nowMs: () => 1_000,
    });

    await getSocketHandler(targetSocket, MACHINE_LIVE_STREAM_SOCKET_EVENT)({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      message: {
        kind: 'control',
        control: {
          v: 1,
          streamId: 'stream_1',
          kind: 'ack',
          nextSequence: 2,
          windowFrames: 1,
          windowBytes: 1_000,
        },
      },
    });

    expect(targetEmit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, {
      type: 'machine-live-stream',
      error: 'live_stream_start_required',
    });
    expect(to).not.toHaveBeenCalled();
  });

  it('ignores stale target ack controls without draining queued frames', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const emit = vi.fn();
    const to = vi.fn(() => ({ emit }));
    const sourceEmit = vi.fn();
    const targetEmit = vi.fn();
    const sourceSocket = createFakeSocket({ emit: sourceEmit, id: 'source-socket' });
    sourceSocket.data = {
      clientType: 'machine-scoped',
      verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
      machineId: 'machine-source',
    };
    const targetSocket = createFakeSocket({ emit: targetEmit, id: 'target-socket' });
    targetSocket.data = {
      clientType: 'machine-scoped',
      verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
      machineId: 'machine-target',
    };
    const ctx = {
      io: { to },
      resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
      serverRoutedLiveStreamEnabled: true,
      relayCaps: {
        ...relayCaps,
        maxTotalBytes: 1_000,
      },
      relayAuthorizationTrustRoots,
      relayWindowFrames: 4,
      relayWindowBytes: 1_000,
      nowMs: () => 1_000,
    };

    machineLiveStreamRelayHandler('user-1', sourceSocket as unknown as LiveStreamRelaySocket, ctx);
    machineLiveStreamRelayHandler('user-1', targetSocket as unknown as LiveStreamRelaySocket, ctx);

    const sourceHandler = getSocketHandler(sourceSocket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    await sourceHandler(startMessage('stream_1', undefined, { maxTotalBytes: 1_000 }));
    await sourceHandler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      message: { kind: 'frame', frame: frame({ sequence: 1, payloadKind: 'image_keyframe', payloadSizeBytes: 3 }) },
    });
    await sourceHandler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      message: { kind: 'frame', frame: frame({ sequence: 2, payloadKind: 'image_delta', payloadSizeBytes: 3 }) },
    });

    const targetHandler = getSocketHandler(targetSocket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    // Establish the accepted ACK frontier without releasing the queued picture.
    await targetHandler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      message: { kind: 'control', control: { v: 1, streamId: 'stream_1', kind: 'ack', nextSequence: 2, windowFrames: 0 } },
    });
    await targetHandler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      message: {
        kind: 'control',
        control: {
          v: 1,
          streamId: 'stream_1',
          kind: 'ack',
          nextSequence: 1,
          windowFrames: 1,
          windowBytes: 1_000,
        },
      },
    });

    expect(targetEmit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, {
      type: 'machine-live-stream',
      error: 'stale_live_stream_ack',
    });
    expect(emittedFrames(emit).map((sentFrame) => sentFrame.sequence)).toEqual([1]);
  });

  it('closes relay state and refuses to drain queued frames after authorization expiry', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const emit = vi.fn();
    const to = vi.fn(() => ({ emit }));
    const sourceEmit = vi.fn();
    const targetEmit = vi.fn();
    const sourceSocket = createFakeSocket({ emit: sourceEmit, id: 'source-socket' });
    sourceSocket.data = {
      clientType: 'machine-scoped',
      verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
      machineId: 'machine-source',
    };
    const targetSocket = createFakeSocket({ emit: targetEmit, id: 'target-socket' });
    targetSocket.data = {
      clientType: 'machine-scoped',
      verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
      machineId: 'machine-target',
    };
    let nowMs = 1_000;
    const caps = liveStreamCaps({ maxTotalBytes: 1_000 });
    const ctx = {
      io: { to },
      resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
      serverRoutedLiveStreamEnabled: true,
      relayCaps: {
        ...relayCaps,
        maxTotalBytes: 1_000,
      },
      relayAuthorizationTrustRoots,
      relayWindowFrames: 4,
      relayWindowBytes: 1_000,
      nowMs: () => nowMs,
    };

    machineLiveStreamRelayHandler('user-1', sourceSocket as unknown as LiveStreamRelaySocket, ctx);
    machineLiveStreamRelayHandler('user-1', targetSocket as unknown as LiveStreamRelaySocket, ctx);

    const sourceHandler = getSocketHandler(sourceSocket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    await sourceHandler(startMessage('stream_1', relayAuthorization('stream_1', caps, { exp: 1_500 }), {
      maxTotalBytes: 1_000,
    }));
    await sourceHandler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      message: { kind: 'frame', frame: frame({ sequence: 1, payloadKind: 'image_keyframe', payloadSizeBytes: 3 }) },
    });
    await sourceHandler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      message: { kind: 'frame', frame: frame({ sequence: 2, payloadKind: 'image_delta', payloadSizeBytes: 3 }) },
    });
    expect(emittedFrames(emit).map((sentFrame) => sentFrame.sequence)).toEqual([1]);

    nowMs = 1_600;
    const targetHandler = getSocketHandler(targetSocket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    await targetHandler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      message: {
        kind: 'control',
        control: {
          v: 1,
          streamId: 'stream_1',
          kind: 'ack',
          nextSequence: 2,
          windowFrames: 1,
          windowBytes: 1_000,
        },
      },
    });

    expect(targetEmit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, {
      type: 'machine-live-stream',
      error: 'live_stream_authorization_expired',
    });
    expect(emittedFrames(emit).map((sentFrame) => sentFrame.sequence)).toEqual([1]);
  });

  it('notifies the minted viewer socket when a viewer-targeted stream expires on frame ingress', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const emitByRoom = new Map<string, Mock>();
    const to = vi.fn((room: string) => {
      let emit = emitByRoom.get(room);
      if (!emit) {
        emit = vi.fn();
        emitByRoom.set(room, emit);
      }
      return { emit };
    });
    const sourceEmit = vi.fn();
    const sourceSocket = createFakeSocket({ emit: sourceEmit, id: 'source-socket' });
    sourceSocket.data = {
      clientType: 'machine-scoped',
      verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
      machineId: 'machine-source',
    };
    const viewerSocket = createFakeSocket({ emit: vi.fn(), id: 'viewer-socket-1' });
    viewerSocket.data = { clientType: 'user-scoped' };
    let nowMs = 1_000;
    const ctx = {
      io: { to },
      resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
      serverRoutedLiveStreamEnabled: true,
      relayCaps: { ...relayCaps, maxTotalBytes: 1_000 },
      relayAuthorizationTrustRoots,
      verifyViewerSocketOwnership: verifyUserOneViewerSocketOwnership,
      nowMs: () => nowMs,
    };

    machineLiveStreamRelayHandler('user-1', sourceSocket as unknown as LiveStreamRelaySocket, ctx);
    machineLiveStreamRelayHandler('user-1', viewerSocket as unknown as LiveStreamRelaySocket, ctx);

    const sourceHandler = getSocketHandler(sourceSocket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    await sourceHandler(viewerStartMessage(
      'viewer-socket-1',
      'stream_1',
      { maxTotalBytes: 1_000 },
      { exp: 1_100 },
    ));

    nowMs = 1_101;
    await sourceHandler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      viewerSocketId: 'viewer-socket-1',
      message: { kind: 'frame', frame: frame({ sequence: 1, payloadKind: 'image_keyframe', payloadSizeBytes: 3 }) },
    });

    expect(sourceEmit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, {
      type: 'machine-live-stream',
      error: 'live_stream_authorization_expired',
    });
    expect(to).toHaveBeenCalledWith('viewer-socket-1');
    expect(emitByRoom.get('viewer-socket-1')).toHaveBeenCalledWith(
      MACHINE_LIVE_STREAM_SOCKET_EVENT,
      expect.objectContaining({
        sourceMachineId: 'machine-source',
        targetMachineId: 'machine-target',
        viewerSocketId: 'viewer-socket-1',
        message: {
          kind: 'control',
          control: expect.objectContaining({
            kind: 'stop',
            streamId: 'stream_1',
            reasonCode: 'live_stream_authorization_expired',
          }),
        },
      }),
    );
  });

  it('requests keyframe resync after lost deltas without blocking independent metadata', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const emit = vi.fn();
    const to = vi.fn(() => ({ emit }));
    const socketEmit = vi.fn();
    const observe = vi.fn();
    const socket = createFakeSocket({ emit: socketEmit, id: 'source-socket' });
    socket.data = {
      clientType: 'machine-scoped',
      verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
      machineId: 'machine-source',
    };
    const ctx = {
      io: { to },
      resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
      serverRoutedLiveStreamEnabled: true,
      relayCaps: {
        ...relayCaps,
        maxTotalBytes: 1_000,
      },
      relayAuthorizationTrustRoots,
      relayWindowFrames: 1,
      relayWindowBytes: 1_000,
      nowMs: () => 1_000,
      observability: { emit: observe },
    };

    machineLiveStreamRelayHandler('user-1', socket as unknown as LiveStreamRelaySocket, ctx);

    const handler = getSocketHandler(socket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    await handler(startMessage('stream_1', undefined, { maxTotalBytes: 1_000 }));
    await handler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      message: { kind: 'frame', frame: frame({ sequence: 1, payloadKind: 'image_delta', payloadSizeBytes: 3 }) },
    });
    await handler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      message: { kind: 'frame', frame: frame({ sequence: 2, payloadKind: 'image_delta', payloadSizeBytes: 3 }) },
    });
    await handler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      message: { kind: 'frame', frame: frame({ sequence: 3, payloadKind: 'image_delta', payloadSizeBytes: 3 }) },
    });

    expect(emit).toHaveBeenCalledWith(MACHINE_LIVE_STREAM_SOCKET_EVENT, expect.objectContaining({
      message: expect.objectContaining({
        kind: 'control',
        control: expect.objectContaining({
          kind: 'keyframe_required',
          reasonCode: 'relay_window_pressure',
        }),
      }),
    }));
    await handler({
      v: 1, sourceMachineId: 'machine-source', targetMachineId: 'machine-target',
      message: { kind: 'frame', frame: frame({ sequence: 4, payloadKind: 'metadata', payloadSizeBytes: 3 }) },
    });
    expect(emit).toHaveBeenCalledWith(MACHINE_LIVE_STREAM_SOCKET_EVENT, expect.objectContaining({
      message: { kind: 'frame', frame: expect.objectContaining({ sequence: 4, payloadKind: 'metadata' }) },
    }));
    expect(socketEmit).toHaveBeenCalledWith(MACHINE_LIVE_STREAM_SOCKET_EVENT, expect.objectContaining({
      message: expect.objectContaining({ kind: 'receipt', receipt: expect.objectContaining({
        id: PEER_MEDIATION_RECEIPTS.streamBandwidthCapped,
      }) }),
    }));
    const cappedReceipts = () => socketEmit.mock.calls.filter(([, raw]) => {
      const envelope = MachineLiveStreamRelayEnvelopeV1Schema.parse(raw);
      if (envelope.message.kind !== 'receipt') return false;
      const receipt = MachineLiveStreamReceiptV1Schema.parse(envelope.message.receipt);
      return receipt.id === PEER_MEDIATION_RECEIPTS.streamBandwidthCapped;
    });
    expect(cappedReceipts()).toHaveLength(1);

    // A recovery episode requests one keyframe from the source and tells the viewer
    // once, even when more dependent deltas arrive before the replacement picture.
    const recoveryControls = () => emit.mock.calls.filter(([, raw]) => {
      const envelope = MachineLiveStreamRelayEnvelopeV1Schema.parse(raw);
      return envelope.message.kind === 'control' && envelope.message.control.kind === 'keyframe_required';
    });
    expect(recoveryControls()).toHaveLength(2);
    // A replacement keyframe recovers the baseline, so another loss is visible
    // even at the same clock value (OB-COMPUTER-RUNTIME-1114, C-SR08/09).
    await handler({
      v: 1, sourceMachineId: 'machine-source', targetMachineId: 'machine-target',
      message: { kind: 'frame', frame: frame({ sequence: 5, payloadKind: 'image_keyframe', payloadSizeBytes: 3 }) },
    });
    emit.mockClear();
    for (const sequence of [6, 7, 8]) {
      await handler({
        v: 1, sourceMachineId: 'machine-source', targetMachineId: 'machine-target',
        message: { kind: 'frame', frame: frame({ sequence, payloadKind: 'image_delta', payloadSizeBytes: 3 }) },
      });
    }
    expect(emit).toHaveBeenCalledWith(MACHINE_LIVE_STREAM_SOCKET_EVENT, expect.objectContaining({
      message: expect.objectContaining({ kind: 'control', control: expect.objectContaining({
        kind: 'keyframe_required', reasonCode: 'relay_window_pressure',
      }) }),
    }));
    expect(recoveryControls()).toHaveLength(2);
    expect(cappedReceipts()).toHaveLength(2);
    // Close after both pressure losses: diagnostic throttling must not suppress
    // the authoritative totals, including deltas rejected during resync.
    await handler({
      v: 1, sourceMachineId: 'machine-source', targetMachineId: 'machine-target',
      message: { kind: 'control', control: { v: 1, streamId: 'stream_1', kind: 'stop', reasonCode: 'done' } },
    });
    expect(observe).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'flow.closed',
      data: expect.objectContaining({
        bytesIn: 24, bytesOut: 6,
        bytesRelayed: 6, framesRelayed: 2, bytesDropped: 18, framesDropped: 6,
      }),
    }));
    expect(cappedReceipts()).toHaveLength(2);
  });

  it('requires a live-stream start before relaying frames', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const emit = vi.fn();
    const to = vi.fn(() => ({ emit }));
    const socketEmit = vi.fn();
    // Socket.IO is a platform boundary; the server socket testkit provides the minimal real event surface.
    const socket = createFakeSocket({ emit: socketEmit, id: 'source-socket' });
    socket.data = {
      clientType: 'machine-scoped',
      verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
      machineId: 'machine-source',
    };

    machineLiveStreamRelayHandler('user-1', socket as unknown as LiveStreamRelaySocket, {
      io: { to },
      resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
      serverRoutedLiveStreamEnabled: true,
      relayCaps,
      relayAuthorizationTrustRoots,
      nowMs: () => 1_000,
    });

    const handler = getSocketHandler(socket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    await handler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      message: { kind: 'frame', frame: frame({ sequence: 1, payloadSizeBytes: 4 }) },
    });

    expect(socketEmit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, {
      type: 'machine-live-stream',
      error: 'live_stream_start_required',
    });
    expect(to).not.toHaveBeenCalledWith('machine:machine-target:user-1:installation:test-machine-installation');
  });

  it('enforces concurrent stream caps per source socket', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const emit = vi.fn();
    const to = vi.fn(() => ({ emit }));
    const socketEmit = vi.fn();
    // Socket.IO is a platform boundary; the server socket testkit provides the minimal real event surface.
    const socket = createFakeSocket({ emit: socketEmit, id: 'source-socket' });
    socket.data = {
      clientType: 'machine-scoped',
      verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
      machineId: 'machine-source',
    };

    machineLiveStreamRelayHandler('user-1', socket as unknown as LiveStreamRelaySocket, {
      io: { to },
      resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
      serverRoutedLiveStreamEnabled: true,
      relayCaps: {
        ...relayCaps,
        maxConcurrentStreamsPerSocket: 1,
      },
      relayAuthorizationTrustRoots,
      nowMs: () => 1_000,
    });

    const handler = getSocketHandler(socket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    await handler(startMessage('stream_1'));
    await handler(startMessage('stream_2'));

    expect(socketEmit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, {
      type: 'machine-live-stream',
      error: 'max_concurrent_streams_per_socket_exceeded',
    });
  });

  it('enforces concurrent stream caps when another socket tries to attach to stale stream state', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const to = vi.fn(() => ({ emit: vi.fn() }));
    const firstEmit = vi.fn();
    const secondEmit = vi.fn();
    const firstSocket = createFakeSocket({ emit: firstEmit, id: 'source-socket-1' });
    firstSocket.data = {
      clientType: 'machine-scoped',
      verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
      machineId: 'machine-source',
    };
    const secondSocket = createFakeSocket({ emit: secondEmit, id: 'source-socket-2' });
    secondSocket.data = {
      clientType: 'machine-scoped',
      verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
      machineId: 'machine-source',
    };
    const ctx = {
      io: { to },
      resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
      serverRoutedLiveStreamEnabled: true,
      relayCaps: {
        ...relayCaps,
        maxConcurrentStreamsPerAccount: 1,
        maxConcurrentStreamsPerSocket: 1,
        maxConcurrentStreamsPerMachine: 1,
      },
      relayAuthorizationTrustRoots,
      nowMs: () => 1_000,
    };

    machineLiveStreamRelayHandler('user-1', firstSocket as unknown as LiveStreamRelaySocket, ctx);
    machineLiveStreamRelayHandler('user-1', secondSocket as unknown as LiveStreamRelaySocket, ctx);

    await getSocketHandler(firstSocket, MACHINE_LIVE_STREAM_SOCKET_EVENT)(startMessage('stream_1'));
    await getSocketHandler(secondSocket, MACHINE_LIVE_STREAM_SOCKET_EVENT)(startMessage('stream_1'));

    expect(secondEmit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, {
      type: 'machine-live-stream',
      error: 'max_concurrent_streams_per_account_exceeded',
    });
  });

  it('prunes expired stream state before running concurrency checks for a replacement start', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const to = vi.fn(() => ({ emit: vi.fn() }));
    const firstEmit = vi.fn();
    const secondEmit = vi.fn();
    const firstSocket = createFakeSocket({ emit: firstEmit, id: 'source-socket-1' });
    firstSocket.data = {
      clientType: 'machine-scoped',
      verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
      machineId: 'machine-source',
    };
    const secondSocket = createFakeSocket({ emit: secondEmit, id: 'source-socket-2' });
    secondSocket.data = {
      clientType: 'machine-scoped',
      verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
      machineId: 'machine-source',
    };
    let nowMs = 1_000;
    const ctx = {
      io: { to },
      resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
      serverRoutedLiveStreamEnabled: true,
      relayCaps: {
        ...relayCaps,
        maxConcurrentStreamsPerAccount: 1,
        maxConcurrentStreamsPerSocket: 1,
        maxConcurrentStreamsPerMachine: 1,
      },
      relayAuthorizationTrustRoots,
      nowMs: () => nowMs,
    };

    machineLiveStreamRelayHandler('user-1', firstSocket as unknown as LiveStreamRelaySocket, ctx);
    machineLiveStreamRelayHandler('user-1', secondSocket as unknown as LiveStreamRelaySocket, ctx);

    await getSocketHandler(firstSocket, MACHINE_LIVE_STREAM_SOCKET_EVENT)(
      startMessage('stream_1', relayAuthorization('stream_1', liveStreamCaps(), { exp: 1_100 })),
    );
    nowMs = 1_101;
    await getSocketHandler(secondSocket, MACHINE_LIVE_STREAM_SOCKET_EVENT)(
      startMessage('stream_1', relayAuthorization('stream_1', liveStreamCaps(), { iat: 1_100, exp: 2_000 })),
    );

    expect(secondEmit).not.toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, {
      type: 'machine-live-stream',
      error: 'max_concurrent_streams_per_account_exceeded',
    });
    expect(secondEmit).not.toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, expect.objectContaining({
      error: expect.stringMatching(/concurrent/),
    }));
  });

  it('does not count expired streams against concurrency caps for a different stream id', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const to = vi.fn(() => ({ emit: vi.fn() }));
    const firstEmit = vi.fn();
    const secondEmit = vi.fn();
    const firstSocket = createFakeSocket({ emit: firstEmit, id: 'source-socket-1' });
    firstSocket.data = {
      clientType: 'machine-scoped',
      verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
      machineId: 'machine-source',
    };
    const secondSocket = createFakeSocket({ emit: secondEmit, id: 'source-socket-2' });
    secondSocket.data = {
      clientType: 'machine-scoped',
      verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
      machineId: 'machine-source',
    };
    let nowMs = 1_000;
    const ctx = {
      io: { to },
      resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
      serverRoutedLiveStreamEnabled: true,
      relayCaps: {
        ...relayCaps,
        maxConcurrentStreamsPerAccount: 1,
        maxConcurrentStreamsPerSocket: 1,
        maxConcurrentStreamsPerMachine: 1,
      },
      relayAuthorizationTrustRoots,
      nowMs: () => nowMs,
    };

    machineLiveStreamRelayHandler('user-1', firstSocket as unknown as LiveStreamRelaySocket, ctx);
    machineLiveStreamRelayHandler('user-1', secondSocket as unknown as LiveStreamRelaySocket, ctx);

    await getSocketHandler(firstSocket, MACHINE_LIVE_STREAM_SOCKET_EVENT)(
      startMessage('stream_1', relayAuthorization('stream_1', liveStreamCaps(), { exp: 1_100 })),
    );
    nowMs = 1_101;
    await getSocketHandler(secondSocket, MACHINE_LIVE_STREAM_SOCKET_EVENT)(
      startMessage('stream_2', relayAuthorization('stream_2', liveStreamCaps(), { iat: 1_100, exp: 2_000 })),
    );

    expect(secondEmit).not.toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, expect.objectContaining({
      error: expect.stringMatching(/concurrent/),
    }));
  });

  it('delivers viewer-targeted frames to the per-tab viewer socket, not the target machine room', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const emit = vi.fn();
    const to = vi.fn(() => ({ emit }));
    const socket = createFakeSocket({ emit: vi.fn(), id: 'source-socket' });
    socket.data = { clientType: 'machine-scoped', verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
 machineId: 'machine-source' };

    machineLiveStreamRelayHandler('user-1', socket as unknown as LiveStreamRelaySocket, {
      io: { to },
      resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
      serverRoutedLiveStreamEnabled: true,
      relayCaps: { ...relayCaps, maxTotalBytes: 1_000 },
      relayAuthorizationTrustRoots,
      verifyViewerSocketOwnership: verifyUserOneViewerSocketOwnership,
      nowMs: () => 1_000,
    });

    const handler = getSocketHandler(socket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    await handler(viewerStartMessage('viewer-socket-1', 'stream_1', { maxTotalBytes: 1_000 }));
    await handler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      viewerSocketId: 'viewer-socket-1',
      message: { kind: 'frame', frame: frame({ sequence: 1, payloadKind: 'image_keyframe', payloadSizeBytes: 3 }) },
    });

    expect(to).toHaveBeenCalledWith('viewer-socket-1');
    expect(to).not.toHaveBeenCalledWith('machine:machine-target:user-1:installation:test-machine-installation');
    expect(emit).toHaveBeenCalledWith(MACHINE_LIVE_STREAM_SOCKET_EVENT, expect.objectContaining({
      message: expect.objectContaining({ kind: 'frame' }),
    }));
  });

  it('fails closed instead of relaying viewer-path controls to the source machine room when viewerSocketId is missing', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const emitByRoom = new Map<string, Mock>();
    const to = vi.fn((room: string) => {
      let emit = emitByRoom.get(room);
      if (!emit) {
        emit = vi.fn();
        emitByRoom.set(room, emit);
      }
      return { emit };
    });
    const sourceEmit = vi.fn();
    const sourceSocket = createFakeSocket({ emit: sourceEmit, id: 'source-socket' });
    sourceSocket.data = { clientType: 'machine-scoped', verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
 machineId: 'machine-source' };

    machineLiveStreamRelayHandler('user-1', sourceSocket as unknown as LiveStreamRelaySocket, {
      io: { to },
      resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
      serverRoutedLiveStreamEnabled: true,
      relayCaps: { ...relayCaps, maxTotalBytes: 1_000 },
      relayAuthorizationTrustRoots,
      nowMs: () => 1_000,
    });

    await getSocketHandler(sourceSocket, MACHINE_LIVE_STREAM_SOCKET_EVENT)({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-source',
      message: {
        kind: 'control',
        control: {
          v: 1,
          streamId: 'stream_1',
          kind: 'pause',
          reasonCode: 'viewer_unreachable',
        },
      },
    });

    expect(to).not.toHaveBeenCalledWith('machine:machine-source:user-1:installation:test-machine-installation');
    expect(sourceEmit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, {
      type: 'machine-live-stream',
      error: 'viewer_socket_required',
    });
    expect(sourceEmit).toHaveBeenCalledWith(MACHINE_LIVE_STREAM_SOCKET_EVENT, expect.objectContaining({
      message: expect.objectContaining({
        kind: 'receipt',
        receipt: expect.objectContaining({
          routeKind: 'server_relay',
          flowKind: 'live_stream',
          reasonCode: 'viewer_socket_required',
        }),
      }),
    }));
  });

  it('fails closed instead of delivering no-state self-target controls to an envelope viewerSocketId', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const emitByRoom = new Map<string, Mock>();
    const to = vi.fn((room: string) => {
      let emit = emitByRoom.get(room);
      if (!emit) {
        emit = vi.fn();
        emitByRoom.set(room, emit);
      }
      return { emit };
    });
    const sourceEmit = vi.fn();
    const sourceSocket = createFakeSocket({ emit: sourceEmit, id: 'source-socket' });
    sourceSocket.data = { clientType: 'machine-scoped', verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
 machineId: 'machine-source' };

    machineLiveStreamRelayHandler('user-1', sourceSocket as unknown as LiveStreamRelaySocket, {
      io: { to },
      resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
      serverRoutedLiveStreamEnabled: true,
      relayCaps: { ...relayCaps, maxTotalBytes: 1_000 },
      relayAuthorizationTrustRoots,
      nowMs: () => 1_000,
    });

    await getSocketHandler(sourceSocket, MACHINE_LIVE_STREAM_SOCKET_EVENT)({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-source',
      viewerSocketId: 'viewer-socket-evil',
      message: {
        kind: 'control',
        control: {
          v: 1,
          streamId: 'stream_1',
          kind: 'pause',
          reasonCode: 'viewer_unreachable',
        },
      },
    });

    expect(to).not.toHaveBeenCalledWith('viewer-socket-evil');
    expect(to).not.toHaveBeenCalledWith('machine:machine-source:user-1:installation:test-machine-installation');
    expect(sourceEmit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, {
      type: 'machine-live-stream',
      error: 'viewer_socket_required',
    });
  });

  it('fails closed instead of relaying source controls to a target machine after viewer state is gone', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const emitByRoom = new Map<string, Mock>();
    const to = vi.fn((room: string) => {
      let emit = emitByRoom.get(room);
      if (!emit) {
        emit = vi.fn();
        emitByRoom.set(room, emit);
      }
      return { emit };
    });
    const sourceEmit = vi.fn();
    const sourceSocket = createFakeSocket({ emit: sourceEmit, id: 'source-socket' });
    sourceSocket.data = { clientType: 'machine-scoped', verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
 machineId: 'machine-source' };
    const viewerSocket = createFakeSocket({ emit: vi.fn(), id: 'viewer-socket-1' });
    viewerSocket.data = { clientType: 'user-scoped' };

    machineLiveStreamRelayHandler('user-1', sourceSocket as unknown as LiveStreamRelaySocket, {
      io: { to },
      resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
      serverRoutedLiveStreamEnabled: true,
      relayCaps: { ...relayCaps, maxTotalBytes: 1_000 },
      relayAuthorizationTrustRoots,
      verifyViewerSocketOwnership: verifyUserOneViewerSocketOwnership,
      nowMs: () => 1_000,
    });
    machineLiveStreamRelayHandler('user-1', viewerSocket as unknown as LiveStreamRelaySocket, {
      io: { to },
      resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
      serverRoutedLiveStreamEnabled: true,
      relayCaps: { ...relayCaps, maxTotalBytes: 1_000 },
      relayAuthorizationTrustRoots,
      verifyViewerSocketOwnership: verifyUserOneViewerSocketOwnership,
      nowMs: () => 1_000,
    });

    const sourceHandler = getSocketHandler(sourceSocket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    await sourceHandler(viewerStartMessage('viewer-socket-1', 'stream_1', { maxTotalBytes: 1_000 }));
    getSocketHandler(viewerSocket, 'disconnect')();
    to.mockClear();
    sourceEmit.mockClear();

    await sourceHandler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      message: {
        kind: 'control',
        control: { v: 1, streamId: 'stream_1', kind: 'pause', reasonCode: 'viewer_unreachable' },
      },
    });

    expect(to).not.toHaveBeenCalledWith('machine:machine-target:user-1:installation:test-machine-installation');
    expect(sourceEmit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, {
      type: 'machine-live-stream',
      error: 'live_stream_start_required',
    });
  });

  it('fails closed instead of relaying viewer-path frames to the source machine room when viewerSocketId is missing', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const emitByRoom = new Map<string, Mock>();
    const to = vi.fn((room: string) => {
      let emit = emitByRoom.get(room);
      if (!emit) {
        emit = vi.fn();
        emitByRoom.set(room, emit);
      }
      return { emit };
    });
    const sourceEmit = vi.fn();
    const sourceSocket = createFakeSocket({ emit: sourceEmit, id: 'source-socket' });
    sourceSocket.data = { clientType: 'machine-scoped', verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
 machineId: 'machine-source' };

    machineLiveStreamRelayHandler('user-1', sourceSocket as unknown as LiveStreamRelaySocket, {
      io: { to },
      resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
      serverRoutedLiveStreamEnabled: true,
      relayCaps: { ...relayCaps, maxTotalBytes: 1_000 },
      relayAuthorizationTrustRoots,
      relayWindowFrames: 4,
      relayWindowBytes: 1_000,
      nowMs: () => 1_000,
    });

    const sourceHandler = getSocketHandler(sourceSocket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    await sourceHandler(selfTargetStartMessage('stream_1', { maxTotalBytes: 1_000 }));
    await sourceHandler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-source',
      message: { kind: 'frame', frame: frame({ sequence: 1, payloadKind: 'image_keyframe', payloadSizeBytes: 3 }) },
    });

    expect(to).not.toHaveBeenCalledWith('machine:machine-source:user-1:installation:test-machine-installation');
    expect(emitByRoom.get('machine:machine-source:user-1:installation:test-machine-installation')).toBeUndefined();
    expect(sourceEmit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, {
      type: 'machine-live-stream',
      error: 'viewer_socket_required',
    });
    expect(sourceEmit).toHaveBeenCalledWith(MACHINE_LIVE_STREAM_SOCKET_EVENT, expect.objectContaining({
      message: expect.objectContaining({
        kind: 'receipt',
        receipt: expect.objectContaining({
          streamId: 'stream_1',
          routeKind: 'server_relay',
          flowKind: 'live_stream',
          reasonCode: 'viewer_socket_required',
        }),
      }),
    }));
  });

  it('emits viewer_socket_required when an ack-drained self-target frame cannot reach a viewer', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const emitByRoom = new Map<string, Mock>();
    const to = vi.fn((room: string) => {
      let emit = emitByRoom.get(room);
      if (!emit) {
        emit = vi.fn();
        emitByRoom.set(room, emit);
      }
      return { emit };
    });
    const sourceEmit = vi.fn();
    const sourceSocket = createFakeSocket({ emit: sourceEmit, id: 'source-socket' });
    sourceSocket.data = { clientType: 'machine-scoped', verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
 machineId: 'machine-source' };

    machineLiveStreamRelayHandler('user-1', sourceSocket as unknown as LiveStreamRelaySocket, {
      io: { to },
      resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
      serverRoutedLiveStreamEnabled: true,
      relayCaps: { ...relayCaps, maxTotalBytes: 1_000 },
      relayAuthorizationTrustRoots,
      relayWindowFrames: 4,
      relayWindowBytes: 1_000,
      nowMs: () => 1_000,
    });

    const sourceHandler = getSocketHandler(sourceSocket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    await sourceHandler(selfTargetStartMessage('stream_1', { maxTotalBytes: 1_000 }));
    await sourceHandler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-source',
      message: {
        kind: 'control',
        control: { v: 1, streamId: 'stream_1', kind: 'ack', nextSequence: 1, windowFrames: 0, windowBytes: 1_000 },
      },
    });
    sourceEmit.mockClear();
    await sourceHandler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-source',
      message: { kind: 'frame', frame: frame({ sequence: 1, payloadKind: 'image_keyframe', payloadSizeBytes: 3 }) },
    });
    sourceEmit.mockClear();

    await sourceHandler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-source',
      message: {
        kind: 'control',
        control: { v: 1, streamId: 'stream_1', kind: 'ack', nextSequence: 1, windowFrames: 1, windowBytes: 1_000 },
      },
    });

    expect(sourceEmit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, {
      type: 'machine-live-stream',
      error: 'viewer_socket_required',
    });
    expect(sourceEmit).toHaveBeenCalledWith(MACHINE_LIVE_STREAM_SOCKET_EVENT, expect.objectContaining({
      message: expect.objectContaining({
        kind: 'receipt',
        receipt: expect.objectContaining({
          streamId: 'stream_1',
          reasonCode: 'viewer_socket_required',
        }),
      }),
    }));
  });

  it('routes cap-failure controls to the server-held viewer socket, not a self-asserted envelope socket', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const emitByRoom = new Map<string, Mock>();
    const to = vi.fn((room: string) => {
      let emit = emitByRoom.get(room);
      if (!emit) {
        emit = vi.fn();
        emitByRoom.set(room, emit);
      }
      return { emit };
    });
    const sourceEmit = vi.fn();
    const socket = createFakeSocket({ emit: sourceEmit, id: 'source-socket' });
    socket.data = { clientType: 'machine-scoped', verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
 machineId: 'machine-source' };

    machineLiveStreamRelayHandler('user-1', socket as unknown as LiveStreamRelaySocket, {
      io: { to },
      resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
      serverRoutedLiveStreamEnabled: true,
      relayCaps: { ...relayCaps, maxTotalBytes: 5 },
      relayAuthorizationTrustRoots,
      verifyViewerSocketOwnership: verifyUserOneViewerSocketOwnership,
      nowMs: () => 1_000,
    });

    const handler = getSocketHandler(socket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    await handler(viewerStartMessage('viewer-socket-1', 'stream_1', { maxTotalBytes: 5 }));
    await handler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      viewerSocketId: 'viewer-socket-2',
      message: { kind: 'frame', frame: frame({ sequence: 1, payloadKind: 'image_keyframe', payloadSizeBytes: 6 }) },
    });

    expect(to).toHaveBeenCalledWith('viewer-socket-1');
    expect(to).not.toHaveBeenCalledWith('viewer-socket-2');
    expect(emitByRoom.get('viewer-socket-1')).toHaveBeenCalledWith(
      MACHINE_LIVE_STREAM_SOCKET_EVENT,
      expect.objectContaining({
        viewerSocketId: 'viewer-socket-1',
        message: expect.objectContaining({
          kind: 'control',
          control: expect.objectContaining({
            kind: 'stop',
            reasonCode: 'max_total_bytes_exceeded',
          }),
        }),
      }),
    );
  });

  it('accepts ack/control from a user-scoped viewer socket without machine scoping', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const emit = vi.fn();
    const to = vi.fn(() => ({ emit }));
    const sourceSocket = createFakeSocket({ emit: vi.fn(), id: 'source-socket' });
    sourceSocket.data = { clientType: 'machine-scoped', verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
 machineId: 'machine-source' };
    const viewerEmit = vi.fn();
    const viewerSocket = createFakeSocket({ emit: viewerEmit, id: 'viewer-socket-1' });
    viewerSocket.data = { clientType: 'user-scoped' };
    const ctx = {
      io: { to },
      resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
      serverRoutedLiveStreamEnabled: true,
      relayCaps: { ...relayCaps, maxTotalBytes: 1_000 },
      relayAuthorizationTrustRoots,
      relayWindowFrames: 4,
      relayWindowBytes: 1_000,
      verifyViewerSocketOwnership: verifyUserOneViewerSocketOwnership,
      nowMs: () => 1_000,
    };

    machineLiveStreamRelayHandler('user-1', sourceSocket as unknown as LiveStreamRelaySocket, ctx);
    machineLiveStreamRelayHandler('user-1', viewerSocket as unknown as LiveStreamRelaySocket, ctx);

    const sourceHandler = getSocketHandler(sourceSocket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    await sourceHandler(viewerStartMessage('viewer-socket-1', 'stream_1', { maxTotalBytes: 1_000 }));
    await sourceHandler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      viewerSocketId: 'viewer-socket-1',
      message: { kind: 'frame', frame: frame({ sequence: 1, payloadKind: 'image_keyframe', payloadSizeBytes: 3 }) },
    });
    await sourceHandler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      viewerSocketId: 'viewer-socket-1',
      message: { kind: 'frame', frame: frame({ sequence: 2, payloadKind: 'image_delta', payloadSizeBytes: 3 }) },
    });

    // Only the first keyframe drains until the viewer advertises credit.
    expect(emittedFrames(emit).map((sentFrame) => sentFrame.sequence)).toEqual([1]);

    // The viewer (a user-scoped socket whose id matches the minted viewerSocketId) acks.
    const viewerHandler = getSocketHandler(viewerSocket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    await viewerHandler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      viewerSocketId: 'viewer-socket-1',
      message: {
        kind: 'control',
        control: { v: 1, streamId: 'stream_1', kind: 'ack', nextSequence: 2, windowFrames: 1, windowBytes: 1_000 },
      },
    });

    expect(viewerEmit).not.toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, expect.objectContaining({
      error: 'machine_scoped_socket_required',
    }));
    expect(emittedFrames(emit).map((sentFrame) => sentFrame.sequence)).toEqual([1, 2]);
  });

  it('rejects ack/control from a different viewer tab than the one minted for the stream', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const emit = vi.fn();
    const to = vi.fn(() => ({ emit }));
    const sourceSocket = createFakeSocket({ emit: vi.fn(), id: 'source-socket' });
    sourceSocket.data = { clientType: 'machine-scoped', verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
 machineId: 'machine-source' };
    const wrongViewerEmit = vi.fn();
    const wrongViewerSocket = createFakeSocket({ emit: wrongViewerEmit, id: 'viewer-socket-2' });
    wrongViewerSocket.data = { clientType: 'user-scoped' };
    const ctx = {
      io: { to },
      resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
      serverRoutedLiveStreamEnabled: true,
      relayCaps: { ...relayCaps, maxTotalBytes: 1_000 },
      relayAuthorizationTrustRoots,
      relayWindowFrames: 4,
      relayWindowBytes: 1_000,
      verifyViewerSocketOwnership: verifyUserOneViewerSocketOwnership,
      nowMs: () => 1_000,
    };

    machineLiveStreamRelayHandler('user-1', sourceSocket as unknown as LiveStreamRelaySocket, ctx);
    machineLiveStreamRelayHandler('user-1', wrongViewerSocket as unknown as LiveStreamRelaySocket, ctx);

    const sourceHandler = getSocketHandler(sourceSocket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    await sourceHandler(viewerStartMessage('viewer-socket-1', 'stream_1', { maxTotalBytes: 1_000 }));
    await sourceHandler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      viewerSocketId: 'viewer-socket-1',
      message: { kind: 'frame', frame: frame({ sequence: 1, payloadKind: 'image_keyframe', payloadSizeBytes: 3 }) },
    });
    await sourceHandler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      viewerSocketId: 'viewer-socket-1',
      message: { kind: 'frame', frame: frame({ sequence: 2, payloadKind: 'image_delta', payloadSizeBytes: 3 }) },
    });

    const wrongViewerHandler = getSocketHandler(wrongViewerSocket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    await wrongViewerHandler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      viewerSocketId: 'viewer-socket-2',
      message: {
        kind: 'control',
        control: { v: 1, streamId: 'stream_1', kind: 'ack', nextSequence: 2, windowFrames: 1, windowBytes: 1_000 },
      },
    });

    expect(wrongViewerEmit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, expect.objectContaining({
      error: 'target_machine_ack_required',
    }));
    expect(emittedFrames(emit).map((sentFrame) => sentFrame.sequence)).toEqual([1]);
  });

  it('rejects stop/control from a different viewer tab without closing the stream', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const emit = vi.fn();
    const to = vi.fn(() => ({ emit }));
    const sourceSocket = createFakeSocket({ emit: vi.fn(), id: 'source-socket' });
    sourceSocket.data = { clientType: 'machine-scoped', verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
 machineId: 'machine-source' };
    const viewerEmit = vi.fn();
    const viewerSocket = createFakeSocket({ emit: viewerEmit, id: 'viewer-socket-1' });
    viewerSocket.data = { clientType: 'user-scoped' };
    const wrongViewerEmit = vi.fn();
    const wrongViewerSocket = createFakeSocket({ emit: wrongViewerEmit, id: 'viewer-socket-2' });
    wrongViewerSocket.data = { clientType: 'user-scoped' };
    const ctx = {
      io: { to },
      resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
      serverRoutedLiveStreamEnabled: true,
      relayCaps: { ...relayCaps, maxTotalBytes: 1_000 },
      relayAuthorizationTrustRoots,
      relayWindowFrames: 4,
      relayWindowBytes: 1_000,
      verifyViewerSocketOwnership: verifyUserOneViewerSocketOwnership,
      nowMs: () => 1_000,
    };

    machineLiveStreamRelayHandler('user-1', sourceSocket as unknown as LiveStreamRelaySocket, ctx);
    machineLiveStreamRelayHandler('user-1', viewerSocket as unknown as LiveStreamRelaySocket, ctx);
    machineLiveStreamRelayHandler('user-1', wrongViewerSocket as unknown as LiveStreamRelaySocket, ctx);

    const sourceHandler = getSocketHandler(sourceSocket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    await sourceHandler(viewerStartMessage('viewer-socket-1', 'stream_1', { maxTotalBytes: 1_000 }));
    await sourceHandler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      viewerSocketId: 'viewer-socket-1',
      message: { kind: 'frame', frame: frame({ sequence: 1, payloadKind: 'image_keyframe', payloadSizeBytes: 3 }) },
    });

    const wrongViewerHandler = getSocketHandler(wrongViewerSocket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    await wrongViewerHandler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      viewerSocketId: 'viewer-socket-2',
      message: {
        kind: 'control',
        control: { v: 1, streamId: 'stream_1', kind: 'stop', reasonCode: 'stolen-tab-stop' },
      },
    });

    expect(wrongViewerEmit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, expect.objectContaining({
      error: 'target_machine_control_required',
    }));

    await sourceHandler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      viewerSocketId: 'viewer-socket-1',
      message: { kind: 'frame', frame: frame({ sequence: 2, payloadKind: 'image_delta', payloadSizeBytes: 3 }) },
    });
    const viewerHandler = getSocketHandler(viewerSocket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    await viewerHandler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      viewerSocketId: 'viewer-socket-1',
      message: {
        kind: 'control',
        control: { v: 1, streamId: 'stream_1', kind: 'ack', nextSequence: 2, windowFrames: 1, windowBytes: 1_000 },
      },
    });

    expect(viewerEmit).not.toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, expect.objectContaining({
      error: 'live_stream_start_required',
    }));
    expect(emittedFrames(emit).map((sentFrame) => sentFrame.sequence)).toEqual([1, 2]);
  });

  it('rejects ack/control from the target machine for a viewer-minted stream', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const emit = vi.fn();
    const to = vi.fn(() => ({ emit }));
    const sourceSocket = createFakeSocket({ emit: vi.fn(), id: 'source-socket' });
    sourceSocket.data = { clientType: 'machine-scoped', verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
 machineId: 'machine-source' };
    const targetEmit = vi.fn();
    const targetSocket = createFakeSocket({ emit: targetEmit, id: 'target-socket' });
    targetSocket.data = { clientType: 'machine-scoped', verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
 machineId: 'machine-target' };
    const viewerSocket = createFakeSocket({ emit: vi.fn(), id: 'viewer-socket-1' });
    viewerSocket.data = { clientType: 'user-scoped' };
    const ctx = {
      io: { to },
      resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
      serverRoutedLiveStreamEnabled: true,
      relayCaps: { ...relayCaps, maxTotalBytes: 1_000 },
      relayAuthorizationTrustRoots,
      relayWindowFrames: 4,
      relayWindowBytes: 1_000,
      verifyViewerSocketOwnership: verifyUserOneViewerSocketOwnership,
      nowMs: () => 1_000,
    };

    machineLiveStreamRelayHandler('user-1', sourceSocket as unknown as LiveStreamRelaySocket, ctx);
    machineLiveStreamRelayHandler('user-1', targetSocket as unknown as LiveStreamRelaySocket, ctx);
    machineLiveStreamRelayHandler('user-1', viewerSocket as unknown as LiveStreamRelaySocket, ctx);

    const sourceHandler = getSocketHandler(sourceSocket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    await sourceHandler(viewerStartMessage('viewer-socket-1', 'stream_1', { maxTotalBytes: 1_000 }));
    await sourceHandler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      viewerSocketId: 'viewer-socket-1',
      message: { kind: 'frame', frame: frame({ sequence: 1, payloadKind: 'image_keyframe', payloadSizeBytes: 3 }) },
    });
    await sourceHandler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      viewerSocketId: 'viewer-socket-1',
      message: { kind: 'frame', frame: frame({ sequence: 2, payloadKind: 'image_delta', payloadSizeBytes: 3 }) },
    });

    const targetHandler = getSocketHandler(targetSocket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    await targetHandler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      message: {
        kind: 'control',
        control: { v: 1, streamId: 'stream_1', kind: 'ack', nextSequence: 2, windowFrames: 1, windowBytes: 1_000 },
      },
    });
    await targetHandler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      message: {
        kind: 'control',
        control: { v: 1, streamId: 'stream_1', kind: 'stop', reasonCode: 'target-machine-stop' },
      },
    });

    expect(targetEmit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, expect.objectContaining({
      error: 'target_machine_ack_required',
    }));
    expect(targetEmit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, expect.objectContaining({
      error: 'target_machine_control_required',
    }));

    const viewerHandler = getSocketHandler(viewerSocket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    await viewerHandler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      viewerSocketId: 'viewer-socket-1',
      message: {
        kind: 'control',
        control: { v: 1, streamId: 'stream_1', kind: 'ack', nextSequence: 2, windowFrames: 1, windowBytes: 1_000 },
      },
    });

    expect(emittedFrames(emit).map((sentFrame) => sentFrame.sequence)).toEqual([1, 2]);
  });

  it('reports live_stream_start_required for viewer controls after relay state is gone', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const emit = vi.fn();
    const to = vi.fn(() => ({ emit }));
    const viewerEmit = vi.fn();
    const viewerSocket = createFakeSocket({ emit: viewerEmit, id: 'viewer-socket-1' });
    viewerSocket.data = { clientType: 'user-scoped' };

    machineLiveStreamRelayHandler('user-1', viewerSocket as unknown as LiveStreamRelaySocket, {
      io: { to },
      resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
      serverRoutedLiveStreamEnabled: true,
      relayCaps: { ...relayCaps, maxTotalBytes: 1_000 },
      relayAuthorizationTrustRoots,
      verifyViewerSocketOwnership: verifyUserOneViewerSocketOwnership,
      nowMs: () => 1_000,
    });

    const viewerHandler = getSocketHandler(viewerSocket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    await viewerHandler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      viewerSocketId: 'viewer-socket-1',
      message: {
        kind: 'control',
        control: { v: 1, streamId: 'stream_1', kind: 'ack', nextSequence: 2, windowFrames: 1, windowBytes: 1_000 },
      },
    });
    await viewerHandler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      viewerSocketId: 'viewer-socket-1',
      message: {
        kind: 'sideband_control',
        control: {v:1,streamId:'stream_1',payload:{t:"plain",v:{
          v: 1,
          streamId: 'stream_1',
          sourceId: 'source_1',
          eventId: 'tap_1',
          leaseId: 'lease_1',
          kind: 'tap',
          x: 0.25,
          y: 0.75,
        }}},
      },
    });

    expect(viewerEmit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, expect.objectContaining({
      error: 'live_stream_start_required',
    }));
    expect(viewerEmit).not.toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, expect.objectContaining({
      error: 'target_machine_ack_required',
    }));
    expect(viewerEmit).not.toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, expect.objectContaining({
      error: 'target_machine_control_required',
    }));
  });

  it('tears down a viewer-targeted stream when the minted viewer socket disconnects', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const emitByRoom = new Map<string, Mock>();
    const to = vi.fn((room: string) => {
      let emit = emitByRoom.get(room);
      if (!emit) {
        emit = vi.fn();
        emitByRoom.set(room, emit);
      }
      return { emit };
    });
    const sourceEmit = vi.fn();
    const sourceSocket = createFakeSocket({ emit: sourceEmit, id: 'source-socket' });
    sourceSocket.data = { clientType: 'machine-scoped', verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
 machineId: 'machine-source' };
    const viewerSocket = createFakeSocket({ emit: vi.fn(), id: 'viewer-socket-1' });
    viewerSocket.data = { clientType: 'user-scoped' };
    const ctx = {
      io: { to },
      resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
      serverRoutedLiveStreamEnabled: true,
      relayCaps: { ...relayCaps, maxTotalBytes: 1_000 },
      relayAuthorizationTrustRoots,
      verifyViewerSocketOwnership: verifyUserOneViewerSocketOwnership,
      nowMs: () => 1_000,
    };

    machineLiveStreamRelayHandler('user-1', sourceSocket as unknown as LiveStreamRelaySocket, ctx);
    machineLiveStreamRelayHandler('user-1', viewerSocket as unknown as LiveStreamRelaySocket, ctx);

    const sourceHandler = getSocketHandler(sourceSocket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    await sourceHandler(viewerStartMessage('viewer-socket-1', 'stream_1', { maxTotalBytes: 1_000 }));

    getSocketHandler(viewerSocket, 'disconnect')();

    expect(to).toHaveBeenCalledWith('machine:machine-source:user-1:installation:test-machine-installation');
    expect(emitByRoom.get('machine:machine-source:user-1:installation:test-machine-installation')).toHaveBeenCalledWith(
      MACHINE_LIVE_STREAM_SOCKET_EVENT,
      expect.objectContaining({
        sourceMachineId: 'machine-source',
        targetMachineId: 'machine-target',
        viewerSocketId: 'viewer-socket-1',
        message: {
          kind: 'control',
          control: expect.objectContaining({
            kind: 'stop',
            streamId: 'stream_1',
            reasonCode: 'viewer_disconnected',
          }),
        },
      }),
    );

    await sourceHandler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      viewerSocketId: 'viewer-socket-1',
      message: { kind: 'frame', frame: frame({ sequence: 1, payloadKind: 'image_keyframe', payloadSizeBytes: 3 }) },
    });

    expect(sourceEmit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.ERROR, expect.objectContaining({
      error: 'live_stream_start_required',
    }));
  });

  it('relays one frame to a live viewer and none when the viewer disconnects during admission', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const { EventEmitter } = await import('node:events');
    const emit = vi.fn();
    const localViewer = Object.assign(new EventEmitter(), { connected: true });
    const source = Object.assign(createFakeSocket({ id: 'source-socket' }), {
      nsp: { sockets: new Map([['viewer-socket-1', localViewer]]) },
    });
    source.data = { clientType: 'machine-scoped', machineId: 'machine-source',
      verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID };
    const viewer = createFakeSocket({ emit: vi.fn(), id: 'viewer-socket-1' });
    viewer.data = { clientType: 'user-scoped' };
    const modeStarted = createDeferred<void>();
    const pendingMode = createDeferred<'plain'>();
    let holdMode = false;
    const ctx = {
      io: { to: () => ({ emit }) },
      resolveAccountEncryptionMode: async (): Promise<'plain'> => {
        if (!holdMode) return 'plain';
        modeStarted.resolve();
        return pendingMode.promise;
      },
      serverRoutedLiveStreamEnabled: true,
      relayCaps,
      relayAuthorizationTrustRoots,
      verifyViewerSocketOwnership: verifyUserOneViewerSocketOwnership,
      nowMs: () => 1_000,
    };
    machineLiveStreamRelayHandler('user-1', source as unknown as LiveStreamRelaySocket, ctx);
    machineLiveStreamRelayHandler('user-1', viewer as unknown as LiveStreamRelaySocket, ctx);
    const send = getSocketHandler(source, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    const sendFrame = (streamId: string) => send({
      v: 1, sourceMachineId: 'machine-source', targetMachineId: 'machine-target', viewerSocketId: viewer.id,
      message: { kind: 'frame', frame: frame({ streamId }) },
    });

    await send(viewerStartMessage(viewer.id, 'stream_1'));
    await sendFrame('stream_1');
    expect(emittedFrames(emit).map(frame => frame.streamId)).toEqual(['stream_1']);

    holdMode = true;
    const admitting = send(viewerStartMessage(viewer.id, 'stream_2'));
    await modeStarted.promise;
    localViewer.connected = false;
    localViewer.emit('disconnect');
    getSocketHandler(viewer, 'disconnect')();
    pendingMode.resolve('plain');
    await admitting;
    await sendFrame('stream_2');
    expect(emittedFrames(emit).map(frame => frame.streamId)).toEqual(['stream_1']);
    expect(source.emit).toHaveBeenCalledWith(MACHINE_LIVE_STREAM_SOCKET_EVENT, expect.objectContaining({
      message: { kind: 'control', control: expect.objectContaining({ kind: 'stop', streamId: 'stream_2', reasonCode: 'viewer_disconnected' }) },
    }));
  });

  it('notifies the minted viewer socket when the source machine disconnects', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const emitByRoom = new Map<string, Mock>();
    const to = vi.fn((room: string) => {
      let emit = emitByRoom.get(room);
      if (!emit) {
        emit = vi.fn();
        emitByRoom.set(room, emit);
      }
      return { emit };
    });
    const sourceSocket = createFakeSocket({ emit: vi.fn(), id: 'source-socket' });
    sourceSocket.data = { clientType: 'machine-scoped', verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
 machineId: 'machine-source' };
    const viewerSocket = createFakeSocket({ emit: vi.fn(), id: 'viewer-socket-1' });
    viewerSocket.data = { clientType: 'user-scoped' };
    const ctx = {
      io: { to },
      resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
      serverRoutedLiveStreamEnabled: true,
      relayCaps: { ...relayCaps, maxTotalBytes: 1_000 },
      relayAuthorizationTrustRoots,
      verifyViewerSocketOwnership: verifyUserOneViewerSocketOwnership,
      nowMs: () => 1_000,
    };

    machineLiveStreamRelayHandler('user-1', sourceSocket as unknown as LiveStreamRelaySocket, ctx);
    machineLiveStreamRelayHandler('user-1', viewerSocket as unknown as LiveStreamRelaySocket, ctx);

    await getSocketHandler(sourceSocket, MACHINE_LIVE_STREAM_SOCKET_EVENT)(
      viewerStartMessage('viewer-socket-1', 'stream_1', { maxTotalBytes: 1_000 }),
    );

    getSocketHandler(sourceSocket, 'disconnect')();

    expect(to).toHaveBeenCalledWith('viewer-socket-1');
    expect(emitByRoom.get('viewer-socket-1')).toHaveBeenCalledWith(
      MACHINE_LIVE_STREAM_SOCKET_EVENT,
      expect.objectContaining({
        sourceMachineId: 'machine-source',
        targetMachineId: 'machine-target',
        viewerSocketId: 'viewer-socket-1',
        message: {
          kind: 'control',
          control: expect.objectContaining({
            kind: 'stop',
            streamId: 'stream_1',
            reasonCode: 'socket_disconnected',
          }),
        },
      }),
    );
  });

  it('isolates two viewer tabs so each receives only its own stream', async () => {
    const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
    const emitByRoom = new Map<string, Mock>();
    const to = vi.fn((room: string) => {
      let emit = emitByRoom.get(room);
      if (!emit) {
        emit = vi.fn();
        emitByRoom.set(room, emit);
      }
      return { emit };
    });
    const socket = createFakeSocket({ emit: vi.fn(), id: 'source-socket' });
    socket.data = { clientType: 'machine-scoped', verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
 machineId: 'machine-source' };

    machineLiveStreamRelayHandler('user-1', socket as unknown as LiveStreamRelaySocket, {
      io: { to },
      resolveAccountEncryptionMode: async (): Promise<'plain'> => 'plain',
      serverRoutedLiveStreamEnabled: true,
      relayCaps: {
        ...relayCaps,
        maxConcurrentStreamsPerSocket: 2,
        maxConcurrentStreamsPerAccount: 2,
        maxConcurrentStreamsPerMachine: 2,
        maxTotalBytes: 1_000,
      },
      relayAuthorizationTrustRoots,
      verifyViewerSocketOwnership: verifyUserOneViewerSocketOwnership,
      nowMs: () => 1_000,
    });

    const handler = getSocketHandler(socket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
    await handler(viewerStartMessage('viewer-tab-a', 'stream_a', { maxTotalBytes: 1_000 }));
    await handler(viewerStartMessage('viewer-tab-b', 'stream_b', { maxTotalBytes: 1_000 }));
    await handler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      viewerSocketId: 'viewer-tab-a',
      message: { kind: 'frame', frame: frame({ streamId: 'stream_a', sequence: 1, payloadKind: 'image_keyframe', payloadSizeBytes: 3 }) },
    });
    await handler({
      v: 1,
      sourceMachineId: 'machine-source',
      targetMachineId: 'machine-target',
      viewerSocketId: 'viewer-tab-b',
      message: { kind: 'frame', frame: frame({ streamId: 'stream_b', sequence: 1, payloadKind: 'image_keyframe', payloadSizeBytes: 3 }) },
    });

    const tabAFrames = emittedFrames(emitByRoom.get('viewer-tab-a') ?? vi.fn());
    const tabBFrames = emittedFrames(emitByRoom.get('viewer-tab-b') ?? vi.fn());
    expect(tabAFrames.map((f) => f.streamId)).toEqual(['stream_a']);
    expect(tabBFrames.map((f) => f.streamId)).toEqual(['stream_b']);
  });
});
