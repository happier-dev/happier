import { afterEach, describe, expect, it, vi } from 'vitest';
import { deriveMlDsa65PublicKey, signMlDsa65 } from '@happier-dev/protocol/crypto/mlDsa65';
import {
    createPeerTcpTunnelRelayAuthorizationSigningInputV2,
    encodePeerTcpTunnelBinaryFrameV2,
    PEER_TCP_TUNNEL_BINARY_FRAME_ENCODING_V2,
    PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT,
} from '@happier-dev/protocol';
import { ManagedWakeTargetV1Schema } from '@happier-dev/protocol/machines/managed/managedIntentV1';
import * as storedReadSchemaModule from '@happier-dev/protocol/json/storedReadSchema';

import { registerPeerTcpTunnelRelaySocketHandler } from './registerRelay';
import type { PeerTcpTunnelRelayCoordinator } from './relayCoordinator';
import {
    cooperativeProbeRefusalHeaders,
    prepareCooperativePreview,
} from '@/app/local/services/preview/collectorBootstrap';
import { handleLocalServicePublicWebSocketUpgrade } from '@/app/local/services/public/websocket';
import {
    readPendingManagedWakeTargetsInTx,
    readStoredPendingManagedWakeTarget,
    type ManagedWakeSession,
} from '@/app/machines/managed/managedWakePlacement';

vi.mock('@/storage/db', async () => {
    const { createMachineAdmissionPersistenceBoundary } = await import('../../../../testkit/machineAdmissionPersistenceBoundary');
    const boundary = createMachineAdmissionPersistenceBoundary('user_1');
    return {
        db: boundary.db,
        getDbProviderFromEnv: () => 'sqlite',
    };
});

const signingKeyPair = { publicKey: deriveMlDsa65PublicKey(new Uint8Array(32).fill(31)), secretKey: new Uint8Array(32).fill(31) };
const trustRoots = [{
    keyId: 'w30l_key_1',
    publicKey: Buffer.from(signingKeyPair.publicKey).toString('base64url'),
}] as const;

function signProviderBrokerAuth(tunnelId: string, relaySocketId: string, nowMs: number) {
    const payload = {
        v: 2 as const,
        grantId: `grant_${tunnelId}`,
        accountId: 'user_1',
        targetMachineId: 'machine_1',
        flowKind: 'provider_broker' as const,
        routeKind: 'server_relay' as const,
        tunnelId,
        relaySocketId,
        providerBroker: {
            v: 1 as const,
            kind: 'external_api_key' as const,
            teamId: 'team_1',
            resourceId: 'res_1',
            requestId: 'req_1',
            externalApiKeyId: '11111111-1111-4111-8111-111111111111',
            operationId: null,
            brokerPlacementFingerprint: 'a'.repeat(64),
            assignedAccountId: 'user_1',
            assignedTeamMembershipId: 'mem_1',
        },
        capProfileId: 'provider_broker_application_v1',
        maxFrameBytes: 64 * 1024,
        maxIdleMs: 10_000,
        maxDurationMs: 60_000,
        iat: nowMs - 1_000,
        exp: nowMs + 60_000,
        aud: 'happier-tcp-tunnel-relay-authorization' as const,
    };
    const signature = signMlDsa65(
        Buffer.from(createPeerTcpTunnelRelayAuthorizationSigningInputV2(payload), 'utf8'),
        signingKeyPair.secretKey,
    );
    return {
        payload,
        signature: {
            keyId: 'w30l_key_1',
            alg: 'ml-dsa-65' as const,
            valueBase64Url: Buffer.from(signature).toString('base64url'),
        },
    };
}

describe('W30-L Server tunnel, preview collector, public WebSocket & wake placement cost contracts', () => {
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('S1: registerRelay avoids per-packet setTimeout/clearTimeout churn and Array.sort while enforcing exact idle expiry', async () => {
        vi.useFakeTimers();
        let nowMs = 1_000_000;
        const handlers = new Map<string, (payload?: unknown) => Promise<void> | void>();
        const userSocket = {
            id: 'socket_user_w30l',
            data: { clientType: 'user-scoped' },
            on: vi.fn((event: string, handler: (payload?: unknown) => Promise<void> | void) => {
                handlers.set(event, handler);
            }),
            emit: vi.fn(),
        };
        const forwardedToMachine: unknown[] = [];
        const roomEmit = vi.fn();
        const io = {
            to: vi.fn(() => ({ emit: roomEmit })),
            local: { to: vi.fn(() => ({ emit: roomEmit })) },
        };
        const coordinator: PeerTcpTunnelRelayCoordinator = {
            admit: async () => ({ status: 'attached' }),
            routeMachineEnvelope: () => 'local_exact',
            routeOwnerEnvelope: ({ envelope }) => {
                forwardedToMachine.push(envelope);
                return true;
            },
            release: vi.fn(),
            close: async () => {},
        };

        registerPeerTcpTunnelRelaySocketHandler('user_1', userSocket, {
            io,
            coordinator,
            relayAuthorizationTrustRoots: trustRoots,
            nowMs: () => nowMs,
            serverRoutedEnabled: true,
        });

        const relayHandler = handlers.get(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT)!;
        const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
        const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');

        await relayHandler({
            v: 1,
            scopeUserId: 'user_1',
            sender: { kind: 'user', socketId: userSocket.id },
            recipient: { kind: 'machine', machineId: 'machine_1' },
            frame: {
                v: 1,
                kind: 'open',
                open: {
                    v: 1,
                    kind: 'open',
                    tunnelId: 'tunnel_w30l_1',
                    targetMachineId: 'machine_1',
                    routeKind: 'server_relay',
                    selectedEncoding: PEER_TCP_TUNNEL_BINARY_FRAME_ENCODING_V2,
                    relayAuthorization: signProviderBrokerAuth('tunnel_w30l_1', userSocket.id, nowMs),
                },
            },
        });

        const payloadBytes = new Uint8Array(64).fill(7);
        const sortSpy = vi.spyOn(Array.prototype, 'sort');
        const timersAfterOpen = setTimeoutSpy.mock.calls.length;
        clearTimeoutSpy.mockClear();

        for (let seq = 1; seq <= 50; seq += 1) {
            nowMs += 100;
            const binaryFrame = encodePeerTcpTunnelBinaryFrameV2({
                header: {
                    version: 2,
                    kind: 'data',
                    tunnelId: 'tunnel_w30l_1',
                    direction: 'client_to_daemon',
                    sequence: seq,
                    payloadLength: payloadBytes.byteLength,
                },
                payload: payloadBytes,
            });
            await relayHandler({
                v: 2,
                scopeUserId: 'user_1',
                sender: { kind: 'user', socketId: userSocket.id },
                recipient: { kind: 'machine', machineId: 'machine_1' },
                encoding: PEER_TCP_TUNNEL_BINARY_FRAME_ENCODING_V2,
                frame: binaryFrame,
            });
        }

        // Real-behavior check: open + 50 binary data frames forwarded.
        expect(forwardedToMachine).toHaveLength(51);
        // Cost contract: zero per-packet timer churn and zero Array.sort in buildTunnelKey.
        expect(setTimeoutSpy.mock.calls.length - timersAfterOpen).toBe(0);
        expect(clearTimeoutSpy).toHaveBeenCalledTimes(0);
        expect(sortSpy).toHaveBeenCalledTimes(0);

        // Real-behavior control: advancing to t0 + 10s (1_010_000) does NOT abort because
        // last activity was at 1_005_000; advancing to 1_015_000 DOES abort with relay_cap_exceeded.
        const countBeforeIdle = forwardedToMachine.length;
        nowMs = 1_010_000;
        vi.advanceTimersByTime(10_000);
        expect(forwardedToMachine).toHaveLength(countBeforeIdle);

        nowMs = 1_015_000;
        vi.advanceTimersByTime(5_000);
        expect(forwardedToMachine.length).toBeGreaterThan(countBeforeIdle);
        expect(coordinator.release).toHaveBeenCalledWith('user_1:machine:machine_1:user:tunnel_w30l_1');
    });

    it('S2: collectorBootstrap skips URLSearchParams allocations on ordinary local-service preview asset requests', async () => {
        let searchParamsConstructs = 0;
        const OrigURLSearchParams = globalThis.URLSearchParams;
        vi.stubGlobal('URLSearchParams', new Proxy(OrigURLSearchParams, {
            construct(target, args, newTarget) {
                searchParamsConstructs += 1;
                return Reflect.construct(target, args, newTarget);
            },
        }));

        const baseInput = {
            preview: {
                previewId: 'prev_1',
                originMode: 'host' as const,
            },
            request: {
                method: 'GET',
                path: '/assets/app.bundle.js',
                search: '?v=12345&hash=abcdef',
                headers: { host: 'prev-1.preview.local', 'sec-fetch-dest': 'script' },
            },
            response: {
                writeHead: vi.fn(),
                write: vi.fn(),
                end: vi.fn(),
                destroy: vi.fn(),
            },
        } as any;

        for (let i = 0; i < 60; i += 1) {
            const out = await prepareCooperativePreview({
                ...baseInput,
                request: { ...baseInput.request, search: i % 2 === 0 ? '' : `?v=${i}` },
            });
            expect(out).not.toBeNull();
            expect(cooperativeProbeRefusalHeaders(i % 2 === 0 ? '' : `?v=${i}`, { origin: 'https://app.local' })).toBeNull();
        }

        // Cost contract: zero URLSearchParams allocations when no cooperative collector query parameter is present (was 120).
        expect(searchParamsConstructs).toBe(0);
    });

    it('S3: handleLocalServicePublicWebSocketUpgrade projects headers and parses URL once per upgrade instead of 4x/2x', async () => {
        const fromEntriesSpy = vi.spyOn(Object, 'fromEntries');
        const proxyWebSocket = vi.fn(async () => ({ ok: true as const }));
        const request = {
            url: '/ws/hmr?token=abc',
            headers: {
                host: 'pub-1.preview.local',
                origin: 'https://pub-1.preview.local',
                upgrade: 'websocket',
                connection: 'Upgrade',
                cookie: 'happier_public_preview=tok_1',
            },
            rawHeaders: [],
            socket: { encrypted: true, remoteAddress: '127.0.0.1' },
        };
        const socket = {
            write: vi.fn(),
            end: vi.fn(),
            destroy: vi.fn(),
            destroyed: false,
        } as any;

        await handleLocalServicePublicWebSocketUpgrade(request, socket, new Uint8Array(0), {
            resolveExposureByHost: () => ({ exposureId: 'exp_1' } as any),
            validateAccess: () => ({ ok: true, preview: { previewId: 'prev_1' } as any }),
            proxyWebSocket,
        });

        expect(proxyWebSocket).toHaveBeenCalledTimes(1);
        // Cost contract: zero Object.fromEntries/Object.entries churn (was 5 calls per upgrade).
        expect(fromEntriesSpy).toHaveBeenCalledTimes(0);
    });

    it('S4: managedWakePlacement hoists stored read schema, uses explicit SessionPendingMessage select, and eliminates JSON.stringify keys', async () => {
        const createSchemaSpy = vi.spyOn(storedReadSchemaModule, 'createStoredReadSchema');
        const sampleTarget = ManagedWakeTargetV1Schema.parse({
            homeId: 'srv_home_1',
            managedId: 'managed_1',
            enrolledMachineId: 'machine_1',
            expectedIntentRevision: 1,
            reason: 'admitted-work',
            origin: {
                kind: 'session-input',
                session: { homeId: 'srv_home_1', sessionId: 'sess_0' },
                pendingRequestId: 'req_0',
                requestedAt: 50_000,
            },
        });
        const sessions: ManagedWakeSession[] = Array.from({ length: 30 }, (_, i) => ({
            id: `sess_${i}`,
            accountId: 'user_1',
            archivedAt: null,
            runtimeMachineTarget: null,
            pendingActivationStatus: 'waiting',
            pendingActivationRequestId: `req_${i}`,
            pendingActivationRequestedAt: new Date(50_000),
            pendingActivationManagedTarget: {
                ...sampleTarget,
                origin: {
                    ...sampleTarget.origin,
                    session: { homeId: 'srv_home_1', sessionId: `sess_${i}` },
                    pendingRequestId: `req_${i}`,
                },
            },
        }));

        for (const session of sessions) {
            const target = readStoredPendingManagedWakeTarget(session);
            expect(target?.enrolledMachineId).toBe('machine_1');
        }
        // Cost contract: stored read schema is hoisted at module scope (was 30 createStoredReadSchema calls).
        expect(createSchemaSpy).toHaveBeenCalledTimes(0);

        // Verify readPendingManagedWakeTargetsInTx uses explicit select (omitting wide content blobs) and zero JSON.stringify keys.
        const pendingFindMany = vi.fn(async () => []);
        const managedFindMany = vi.fn(async () => [{
            id: 'managed_1',
            homeId: 'srv_home_1',
            enrolledMachineId: 'machine_1',
            custodianAccountId: 'user_1',
            controllerMachineId: null,
            admittedInput: { enrollmentAccountId: 'user_1' },
            archivedAt: null,
            creationState: 'active',
            allocation: 'bound',
            desired: 'start',
            intentRevision: 1,
            wakeOnAcceptedMessage: true,
        }]);
        const tx = {
            simpleCache: { findUnique: vi.fn(async () => ({ value: 'srv_home_1' })) },
            managedMachine: { findMany: managedFindMany },
            machine: { findMany: vi.fn(async () => []) },
            machineGrant: { findMany: vi.fn(async () => []) },
            teamMember: { findMany: vi.fn(async () => []) },
            sessionPendingMessage: { findMany: pendingFindMany },
        } as any;

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        await readPendingManagedWakeTargetsInTx(tx, sessions.slice(0, 5));

        expect(pendingFindMany).toHaveBeenCalledTimes(1);
        const callArg = (pendingFindMany.mock.calls[0] as any)?.[0];
        expect(callArg?.select).toEqual({
            sessionId: true,
            localId: true,
            status: true,
            messageRole: true,
            authorAccountId: true,
            deliveryState: true,
            providerAction: true,
            inputAdmissionReceipt: true,
        });
        expect(stringifySpy).toHaveBeenCalledTimes(0);
    });
});
