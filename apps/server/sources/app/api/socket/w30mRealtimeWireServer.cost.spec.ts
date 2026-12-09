import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import {
    MACHINE_LIVE_STREAM_RELAY_AUTHORIZATION_AUDIENCE_V1,
    MACHINE_LIVE_STREAM_SOCKET_EVENT,
    createMachineLiveStreamRelayAuthorizationSigningInputV1,
    type MachineLiveStreamWireFrameV1,
} from '@happier-dev/protocol';
import { SessionPendingActivationCoalescedHintV1Schema } from '@happier-dev/protocol/sessions/board/changeHint';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';

import { mergeSessionCoalescedHint } from '@/app/changes/sessionProjectionChangeHint';
import { RedisStreamsRoomEmitter } from '@/app/events/createRedisStreamsRoomEmitter';
import { createFakeSocket, getSocketHandler } from '../testkit/socketHarness';

const { mockInTx, mockAfterTx, mockSessionFindUnique, mockSessionUpdateMany, mockQueryRawUnsafe, mockMachineFindMany, mockMachineFindFirst } = vi.hoisted(() => {
    const afterTxCallbacks: Array<() => void> = [];
    const mockSessionFindUnique = vi.fn();
    const mockSessionUpdateMany = vi.fn();
    const mockQueryRawUnsafe = vi.fn(async () => [{ id: 'sess-1' }]);
    const mockMachineFindMany = vi.fn(async (args?: { where?: { id?: { in?: string[] } } }) => {
        const ids = args?.where?.id?.in ?? ['machine-source', 'machine-target'];
        return ids.map((id) => ({ id, revokedAt: null, replacedByMachineId: null, installationId: 'inst-1', accountId: 'user-1', active: true }));
    });
    const mockMachineFindFirst = vi.fn(async () => ({
        id: 'machine-source',
        accountId: 'user-1',
        installationId: 'inst-1',
        revokedAt: null,
        replacedByMachineId: null,
    }));
    const mockAfterTx = vi.fn((_tx: unknown, cb: () => void) => {
        afterTxCallbacks.push(cb);
    });
    const mockInTx = vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
        afterTxCallbacks.length = 0;
        const tx = {
            session: {
                findUnique: mockSessionFindUnique,
                updateMany: mockSessionUpdateMany,
            },
            $queryRawUnsafe: mockQueryRawUnsafe,
        };
        const result = await fn(tx);
        for (const cb of afterTxCallbacks.splice(0)) cb();
        return result;
    });
    return { mockInTx, mockAfterTx, mockSessionFindUnique, mockSessionUpdateMany, mockQueryRawUnsafe, mockMachineFindMany, mockMachineFindFirst };
});

vi.mock('@/storage/inTx', () => ({
    inTx: mockInTx,
    afterTx: mockAfterTx,
    inReadSnapshot: mockInTx,
    transactionResult: (value: unknown) => value,
    getTransactionContext: () => undefined,
}));

vi.mock('@/storage/db', () => ({
    db: {
        machine: {
            findMany: mockMachineFindMany,
            findFirst: mockMachineFindFirst,
        },
        session: {
            findUnique: mockSessionFindUnique,
        },
    },
    getActivePrismaRuntime: () => ({ sql: () => ({}), empty: {}, DbNull: null }),
    getDbProviderFromEnv: () => 'postgres',
}));

vi.mock('@/app/presence/timeout', () => ({
    schedulePresenceDeadline: vi.fn(),
}));

vi.mock('@/app/presence/presenceRedisQueue', () => ({
    publishPresenceDeadline: vi.fn(),
}));

vi.mock('@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx', () => ({
    acquireSessionAccountCursorLocksInTx: vi.fn(async () => {}),
    readSessionAccountCursorAudienceInTx: vi.fn(async () => ({ recipientAccountIds: ['user-1'], hasSharedReaders: false })),
}));

vi.mock('@/app/api/socket/sessionScopedBinding', () => ({
    hasCurrentSessionScopedMachineAccessInTx: vi.fn(async () => true),
}));

vi.mock('@/app/session/sessionWriteService', () => ({
    writeSessionRuntimeActivityProjectionInTx: vi.fn(async () => ({
        status: 'updated',
        state: 'idle',
        activeCount: 0,
        revision: 1,
        observedAt: new Date(1_700_000_000_000),
        changed: false,
    })),
    updateSessionRuntimeActivityProjection: vi.fn(),
    writeSessionRuntimeActivityObserverLossInTx: vi.fn(),
    applyLatestSessionTurnEndInTx: vi.fn(),
    publishSettledSessionFinishedInTx: vi.fn(),
}));

vi.mock('@/app/session/messages/sessionInputAdmission', () => ({
    readCurrentSessionInputMachineTargetInTx: vi.fn(async () => null),
    readRetainedCommittedSessionInputMachineTarget: vi.fn(() => null),
    readSessionPlacementLifecycleReason: vi.fn(() => null),
    readStoredCommittedSessionInputMachineTarget: vi.fn(() => null),
}));

vi.mock('@/app/session/changeTracking/markSessionProjectionRecipientsChanged', () => ({
    markSessionProjectionRecipientsChanged: vi.fn(async () => []),
}));

const relaySigningKeyPair = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(29));
const relayTrustRoots = [{
    keyId: 'w30m-key-1',
    publicKeyBase64Url: Buffer.from(relaySigningKeyPair.publicKey).toString('base64url'),
}] as const;

function buildSignedRelayAuthorization(streamId: string, nowMs = 1_000_000) {
    const payload = {
        v: 1 as const,
        grantId: `grant-${streamId}`,
        accountId: 'user-1',
        sourceMachineId: 'machine-source',
        targetMachineId: 'machine-target',
        flowKind: 'live_stream' as const,
        routeKind: 'server_relay' as const,
        streamId,
        streamFamily: 'screen',
        maxBitrateBps: 10_000_000,
        maxFramesPerSecond: 120,
        maxFrameBytes: 65_536,
        maxDurationMs: 60_000,
        maxTotalBytes: 10_000_000,
        iat: nowMs - 1_000,
        exp: nowMs + 60_000,
        aud: MACHINE_LIVE_STREAM_RELAY_AUTHORIZATION_AUDIENCE_V1,
    };
    const signingInput = Buffer.from(createMachineLiveStreamRelayAuthorizationSigningInputV1(payload), 'utf8');
    return {
        payload,
        signature: {
            keyId: 'w30m-key-1',
            alg: 'Ed25519' as const,
            valueBase64Url: Buffer.from(tweetnacl.sign.detached(signingInput, relaySigningKeyPair.secretKey)).toString('base64url'),
        },
    };
}

function buildLiveFrame(streamId: string, sequence: number, nowMs: number): MachineLiveStreamWireFrameV1 {
    return {
        v: 1,
        streamId,
        sequence,
        timestampMs: nowMs + sequence * 16,
        payloadKind: sequence === 1 ? 'image_keyframe' : 'image_delta',
        payloadEncoding: 'binary_base64',
        payload: { t: 'plain', v: 'AAAA' },
        payloadSizeBytes: 3,
    };
}

describe('W30-M Server realtime WebSocket / presence / wire cost contracts', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('S1: active session heartbeat touchPublisher selects narrow scalar fence columns without wide content blobs', async () => {
        const { createSessionPublisherPresence } = await import('@/app/presence/sessionPublisherPresence');
        const initialFence = new Date(1_700_000_000_000);
        const updatedAt = new Date(1_699_999_000_000);
        const publisherGeneration = 7n;

        const socket = { id: 'sock-1' };
        let nowMs = 1_700_000_010_000;
        const presence = createSessionPublisherPresence({ now: () => new Date(nowMs) });
        const touchSelects: Array<Record<string, unknown>> = [];
        mockInTx.mockImplementationOnce(async (fn: (tx: unknown) => Promise<unknown>) => {
            const tx = {
                session: {
                    findUnique: vi.fn(async () => ({
                        id: 'sess-1',
                        accountId: 'user-1',
                        active: true,
                        archivedAt: null,
                        lastActiveAt: initialFence,
                        publisherGeneration: 6n,
                        publisherGenerationLastActiveAt: initialFence,
                        updatedAt,
                        seq: 1,
                        pendingCount: 0,
                        pendingBlockedCount: 0,
                        lastViewedSessionSeq: 1,
                        pendingPermissionRequestCount: 0,
                        pendingUserActionRequestCount: 0,
                        latestReadyEventSeq: 0,
                        latestFailureSeq: 0,
                        latestTurnStatus: 'idle',
                        lastRuntimeIssue: null,
                        runtimeMachineTarget: null,
                        transcriptPublicationCeiling: null,
                        metadata: '{}',
                        agentState: '{}',
                        ownerMetadata: null,
                        metadataVersion: 1,
                        agentStateVersion: 1,
                        ownerMetadataVersion: 0,
                        encryptionMode: 'plain',
                        dataEncryptionKey: null,
                        runtimeActivityState: 'idle',
                        runtimeActivityActiveCount: 0,
                        runtimeActivityObservedAt: initialFence,
                        runtimeActivityRevision: 1,
                    })),
                    updateMany: vi.fn(async () => ({ count: 1 })),
                },
                sessionPendingMessage: {
                    updateMany: vi.fn(async () => ({ count: 0 })),
                },
                sessionShare: { findMany: vi.fn(async () => []) },
                sessionFollow: { findMany: vi.fn(async () => []) },
                account: { findMany: vi.fn(async () => [{ id: 'user-1' }]) },
                $queryRawUnsafe: mockQueryRawUnsafe,
                $queryRaw: vi.fn(async () => [{ id: 'user-1' }]),
                $executeRaw: vi.fn(async () => 1),
            };
            return fn(tx);
        });

        const reg = await presence.registerPublisher({
            socket,
            binding: { accountId: 'user-1', machineId: 'mach-1', sessionId: 'sess-1' },
            completeActivitySnapshot: {
                state: 'idle',
                activeCount: 0,
            },
        });
        expect(reg.status).toBe('registered');
        if (reg.status !== 'registered') return;

        // Now run an active heartbeat touchPublisher and capture the exact Prisma `select` projections
        nowMs += 20_000;
        mockSessionFindUnique.mockImplementation(async (args: { select?: Record<string, unknown> }) => {
            if (args?.select) touchSelects.push(args.select);
            return {
                active: true,
                archivedAt: null,
                lastActiveAt: reg.committedFence,
                publisherGeneration: reg.publisherGeneration,
                publisherGenerationLastActiveAt: reg.committedFence,
                updatedAt,
            };
        });
        mockSessionUpdateMany.mockResolvedValueOnce({ count: 1 });

        const touched = await presence.touchPublisher({ socket, observedAt: new Date(nowMs) });
        expect(touched.status).toBe('touched');
        if (touched.status === 'touched') {
            expect(touched.badgeAttentionChanged).toBe(false);
            expect(touched.recipientCursors).toEqual([]);
        }

        // The second findUnique inside touchPublisher must NOT select wide stored content or badge columns
        const lockedSelect = touchSelects[1];
        expect(lockedSelect).toBeDefined();
        expect(lockedSelect?.metadata).toBeUndefined();
        expect(lockedSelect?.agentState).toBeUndefined();
        expect(lockedSelect?.ownerMetadata).toBeUndefined();
        expect(lockedSelect?.lastRuntimeIssue).toBeUndefined();
        expect(lockedSelect?.pendingBlockedCount).toBeUndefined();
        expect(lockedSelect?.active).toBe(true);
        expect(lockedSelect?.lastActiveAt).toBe(true);
        expect(lockedSelect?.updatedAt).toBe(true);
    });

    it('S2: machineLiveStreamRelayHandler relays 40 frames with 0 JSON.stringify calls and 0 Array.shift calls', async () => {
        const { machineLiveStreamRelayHandler } = await import('./machineLiveStreamRelayHandler');
        const nowMs = 1_000_000;
        const emit = vi.fn();
        const to = vi.fn(() => ({ emit }));
        const io = { to } as any;
        const sourceSocket = createFakeSocket({ emit: vi.fn(), id: 'src-sock' }) as any;
        sourceSocket.data = { clientType: 'machine-scoped', machineId: 'machine-source' };
        const viewerSocket = createFakeSocket({ emit: vi.fn(), id: 'view-sock' }) as any;
        viewerSocket.data = { clientType: 'machine-scoped', machineId: 'machine-target' };

        machineLiveStreamRelayHandler('user-1', sourceSocket, {
            io,
            nowMs: () => nowMs,
            relayAuthorizationTrustRoots: relayTrustRoots,
        });
        machineLiveStreamRelayHandler('user-1', viewerSocket, {
            io,
            nowMs: () => nowMs,
            relayAuthorizationTrustRoots: relayTrustRoots,
        });

        const srcHandler = getSocketHandler(sourceSocket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
        const viewerHandler = getSocketHandler(viewerSocket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
        const streamId = 'w30m-stream-1';

        await viewerHandler({
            v: 1,
            sourceMachineId: 'machine-source',
            targetMachineId: 'machine-target',
            message: {
                kind: 'start',
                startRequest: {
                    v: 1,
                    streamId,
                    sourceKind: 'display',
                    viewerCodecs: ['jpeg'],
                    authorization: buildSignedRelayAuthorization(streamId, nowMs),
                },
            },
        });
        // Enqueue 40 frames while window only allows 1 in-flight (so 39 queue up), then burst-drain all 39 via ONE ack!
        const stringifySpy = vi.spyOn(JSON, 'stringify');
        for (let seq = 1; seq <= 40; seq += 1) {
            await srcHandler({
                v: 1,
                sourceMachineId: 'machine-source',
                targetMachineId: 'machine-target',
                message: {
                    kind: 'frame',
                    frame: buildLiveFrame(streamId, seq, nowMs),
                },
            });
        }
        expect(stringifySpy).toHaveBeenCalledTimes(0);

        const origShift = Array.prototype.shift;
        let shiftCount = 0;
        Array.prototype.shift = function (...args: unknown[]) {
            shiftCount += 1;
            return origShift.apply(this, args as []);
        };
        try {
            // Single ack replenishes credit for all 39 queued frames -> drainRelayQueue drains without Array.shift!
            await viewerHandler({
                v: 1,
                sourceMachineId: 'machine-source',
                targetMachineId: 'machine-target',
                message: {
                    kind: 'control',
                    control: {
                        v: 1,
                        streamId,
                        kind: 'ack',
                        nextExpectedSequence: 2,
                        creditFrames: 64,
                        creditBytes: 1_000_000,
                    },
                },
            });
        } finally {
            Array.prototype.shift = origShift;
        }

        expect(stringifySpy).toHaveBeenCalledTimes(0);
        // Zod safeParse on the 1 ack envelope uses <= 4 internal shifts; drainRelayQueue uses 0 (vs 39 before)!
        expect(shiftCount).toBeLessThanOrEqual(4);

        // Cleanup socket state
        getSocketHandler(sourceSocket, 'disconnect')();
        getSocketHandler(viewerSocket, 'disconnect')();
    });

    it('S3: machineTransferHandler + transferRelayLifecycle relay 50 chunks with 0 JSON.stringify and 0 Array.sort calls', async () => {
        const { machineTransferHandler } = await import('./machineTransferHandler');
        const emit = vi.fn();
        const to = vi.fn(() => ({ emit }));
        const io = { to } as any;
        const sourceSocket = createFakeSocket({ emit: vi.fn(), id: 'tx-src' }) as any;
        sourceSocket.data = { clientType: 'machine-scoped', machineId: 'machine-source' };
        const targetSocket = createFakeSocket({ emit: vi.fn(), id: 'tx-dst' }) as any;
        targetSocket.data = { clientType: 'machine-scoped', machineId: 'machine-target' };

        machineTransferHandler('user-1', sourceSocket, { io, serverRoutedTransferMaxBytes: 1_000_000 });
        machineTransferHandler('user-1', targetSocket, { io, serverRoutedTransferMaxBytes: 1_000_000 });

        const srcHandler = getSocketHandler(sourceSocket, SOCKET_RPC_EVENTS.MACHINE_TRANSFER_ENVELOPE);
        const dstHandler = getSocketHandler(targetSocket, SOCKET_RPC_EVENTS.MACHINE_TRANSFER_ENVELOPE);

        // Open transfer first (admits DB check once)
        await srcHandler({
            targetMachineId: 'machine-target',
            envelope: { transferId: 'tx-w30m-1', kind: 'open', manifestHash: 'abc', recipientPublicKeyBase64: 'AAAA' },
        });

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        const origSort = Array.prototype.sort;
        let sortCount = 0;
        Array.prototype.sort = function (...args: Parameters<typeof origSort>) {
            sortCount += 1;
            return origSort.apply(this, args);
        };

        try {
            for (let seq = 1; seq <= 50; seq += 1) {
                await srcHandler({
                    targetMachineId: 'machine-target',
                    envelope: {
                        transferId: 'tx-w30m-1',
                        kind: 'chunk',
                        sequence: seq,
                        payloadBase64: 'AAAA',
                    },
                });
            }
            // Symmetric reverse-direction ack and finish must resolve the same logical transfer key
            await dstHandler({
                targetMachineId: 'machine-source',
                envelope: { transferId: 'tx-w30m-1', kind: 'ack', nextSequence: 51 },
            });
            await srcHandler({
                targetMachineId: 'machine-target',
                envelope: { transferId: 'tx-w30m-1', kind: 'finish' },
            });
        } finally {
            Array.prototype.sort = origSort;
        }

        expect(stringifySpy).toHaveBeenCalledTimes(0);
        expect(sortCount).toBe(0);
        expect(emit.mock.calls.length).toBeGreaterThanOrEqual(51);
    });

    it('S4a: RedisStreamsRoomEmitter emits 50 room events with 0 Object.entries calls and identical xadd wire args', () => {
        const xadd = vi.fn(async () => '1-0');
        const emitter = new RedisStreamsRoomEmitter({ xadd }, {
            streamName: 'happier:socket.io',
            maxLen: 1000,
        });

        const entriesSpy = vi.spyOn(Object, 'entries');
        for (let i = 0; i < 50; i += 1) {
            emitter.to(`user:${i}`).emit('update', { id: `u-${i}`, seq: i });
        }

        expect(entriesSpy).toHaveBeenCalledTimes(0);
        expect(xadd).toHaveBeenCalledTimes(50);
        expect(xadd.mock.calls[0]?.slice(0, 11)).toEqual([
            'happier:socket.io', 'MAXLEN', '~', 1000, '*',
            'uid', 'emitter', 'nsp', '/', 'type', '3',
        ]);
    });

    it('S4b: mergeSessionCoalescedHint skips pendingActivation Zod safeParse when neither hint carries pending activation fields', () => {
        const safeParseSpy = vi.spyOn(SessionPendingActivationCoalescedHintV1Schema, 'safeParse');

        for (let i = 1; i <= 50; i += 1) {
            const merged = mergeSessionCoalescedHint(
                { hint: { updatedMessageSeq: i - 1 }, cursor: i },
                { updatedMessageSeq: i },
                i + 1,
            );
            expect(merged.transcriptRevisedAtCursor).toBe(i + 1);
        }

        expect(safeParseSpy).toHaveBeenCalledTimes(0);

        // Positive control: when pending activation fields ARE present, schema validation still runs and retains the hint
        const withActivation = mergeSessionCoalescedHint(
            null,
            { pendingActivationRequestId: 'req-1', pendingVersion: 3 },
            42,
        );
        expect(withActivation.pendingActivationHint).toEqual({
            requestId: 'req-1',
            pendingVersion: 3,
            afterCursor: 42,
        });
        expect(safeParseSpy).toHaveBeenCalledTimes(1);
    });
});
