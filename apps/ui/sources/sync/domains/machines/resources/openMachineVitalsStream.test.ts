import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FeaturesResponseSchema, type FeaturesResponse } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import {
    MACHINE_LIVE_STREAM_RELAY_AUTHORIZATION_AUDIENCE_V1,
    type MachineLiveStreamRelayAuthorizationV1,
    type MachineLiveStreamSourceAdmissionV1,
} from '@happier-dev/protocol/machines/peer/mediation/stream/v1';
import { MACHINE_VITALS_STREAM_FAMILY, MACHINE_VITALS_STREAM_SOURCES } from '@happier-dev/protocol/machines/vitals/machineVitalsRpcV1';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';

const TOKEN_A = 'header.eyJzdWIiOiJhY2NvdW50LTEifQ.signature';

const mocks = vi.hoisted(() => ({
    getCredentialsForServerUrl: vi.fn(),
    getReadyServerFeatures: vi.fn(),
    resolveRelaySocket: vi.fn(),
    requestSourceAdmission: vi.fn(),
    startDaemonRelay: vi.fn(),
    getActiveServerSnapshot: vi.fn(() => ({
        serverId: 'server-a',
        serverUrl: 'https://server-a.example.test',
        generation: 1,
    })),
    getServerProfileById: vi.fn(() => ({
        id: 'server-a',
        serverUrl: 'https://server-a.example.test',
    })),
    captureAuthority: vi.fn(),
}));

vi.mock('@/auth/storage/tokenStorage', async (importOriginal) => {
    const { createTokenStorageModuleMock } = await import('@/dev/testkit/mocks/tokenStorage');
    return createTokenStorageModuleMock({
        importOriginal,
        tokenStorage: {
            getCredentialsForServerUrl: (...args: unknown[]) => mocks.getCredentialsForServerUrl(...args),
        },
    });
});

vi.mock('@/sync/api/capabilities/getReadyServerFeatures', () => ({
    getReadyServerFeatures: (...args: unknown[]) => mocks.getReadyServerFeatures(...args),
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineLiveStreamRelaySocket', () => ({
    resolveServerScopedMachineLiveStreamRelaySocket: (...args: unknown[]) => mocks.resolveRelaySocket(...args),
}));

vi.mock('../peer/mediation/stream/sourceAdmission', () => ({
    requestMachineLiveStreamSourceAdmission: (...args: unknown[]) => mocks.requestSourceAdmission(...args),
}));

vi.mock('../peer/mediation/stream/relayStartRpc', () => ({
    startMachineLiveStreamRelayViaMachineRpc: (...args: unknown[]) => mocks.startDaemonRelay(...args),
}));

vi.mock('@/sync/domains/server/serverRuntime', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/domains/server/serverRuntime')>(),
    getActiveServerSnapshot: (...args: unknown[]) => mocks.getActiveServerSnapshot(...args),
}));

vi.mock('@/sync/domains/server/serverProfiles', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/domains/server/serverProfiles')>(),
    getServerProfileById: (...args: unknown[]) => mocks.getServerProfileById(...args),
    resolveServerProfileScopeId: (profile: { id: string }) => profile.id,
    resolveServerProfileScopeIdForIdentifier: (id: string) => id,
    areServerProfileIdentifiersEquivalent: (a: string, b: string) => a === b,
    subscribeServerProfiles: () => () => undefined,
}));

vi.mock('@/sync/runtime/orchestration/connectionManager', () => ({
    getAppliedActiveServerId: () => 'server-a',
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope', () => ({
    captureServerRequestAuthorityForServerAccountScope: (...args: unknown[]) => mocks.captureAuthority(...args),
    createServerRequestWithServerScope: ({ activeRequest }: { activeRequest: (path: string, init?: RequestInit) => Promise<Response> }) => activeRequest,
}));

vi.mock('@/sync/http/client', () => ({
    serverFetch: async (path: string, init?: RequestInit) => {
        return await fetch(`https://server-a.example.test${path}`, init);
    },
}));

vi.mock('@/sync/runtime/getSyncSingleton', () => ({
    getSyncSingleton: () => ({
        getEmbedSessionRequestContext: () => null,
    }),
}));

vi.mock('@/sync/domains/state/storage', () => {
    const state = {
        settingsScope: { serverId: 'server-a', accountId: 'account-1' },
        settings: { peerMediationPreferencesV1: { v: 1, flows: {}, byMachineId: {} } },
        machines: {},
        machineListByServerId: {},
    };
    const storage = Object.assign(
        (selector?: (value: typeof state) => unknown) => (typeof selector === 'function' ? selector(state) : state),
        {
            getState: () => state,
            getInitialState: () => state,
            setState: () => undefined,
            subscribe: () => () => undefined,
            destroy: () => undefined,
        },
    );
    return { storage, getStorage: () => storage };
});

import { openMachineVitalsStream } from './openMachineVitalsStream';
import '../peer/mediation/stream/productionRoute';

function createFeatures(): FeaturesResponse {
    return FeaturesResponseSchema.parse({
        features: {
            machines: {
                enabled: true,
                liveStream: {
                    enabled: true,
                    directPeer: { enabled: true },
                    serverRouted: { enabled: true },
                },
            },
        },
        capabilities: {
            machines: {
                liveStream: {
                    serverRouted: {
                        caps: {
                            maxBitrateBps: 64_000,
                            maxFramesPerSecond: 12,
                            maxFrameBytes: 32_000,
                            maxDurationMs: 60_000,
                            maxTotalBytes: 128_000,
                            maxConcurrentStreamsPerAccount: 2,
                            maxConcurrentStreamsPerSocket: 1,
                            maxConcurrentStreamsPerMachine: 1,
                        },
                    },
                },
            },
        },
    });
}

function createSourceAdmission(): MachineLiveStreamSourceAdmissionV1 {
    return {
        payload: {
            v: 1,
            accountId: 'account-1',
            machineId: 'machine-1',
            installationId: 'install-1',
            nonce: 'nonce-1',
            issuedAt: 1_000,
            expiresAt: 61_000,
            liveStreamSourceAdmission: {
                actorAccountId: 'account-1',
                homeServerIdentityId: 'server-a',
                streamFamily: MACHINE_VITALS_STREAM_FAMILY,
                sourceId: MACHINE_VITALS_STREAM_SOURCES.overview,
            },
        },
        proof: {
            alg: 'Ed25519',
            signatureBase64Url: 'AbCdEf012_-',
        },
    } as unknown as MachineLiveStreamSourceAdmissionV1;
}

function createRelayAuthorization(streamId: string, viewerSocketId: string): MachineLiveStreamRelayAuthorizationV1 {
    return {
        payload: {
            v: 1,
            grantId: 'relay_grant_1',
            accountId: 'account-1',
            sourceMachineId: 'machine-1',
            targetMachineId: 'machine-1',
            flowKind: 'live_stream',
            routeKind: 'server_relay',
            streamId,
            streamFamily: MACHINE_VITALS_STREAM_FAMILY,
            sourceId: MACHINE_VITALS_STREAM_SOURCES.overview,
            viewerSocketId,
            maxBitrateBps: 64_000,
            maxFramesPerSecond: 12,
            maxFrameBytes: 32_000,
            maxDurationMs: 60_000,
            maxTotalBytes: 128_000,
            iat: 1_000,
            exp: Date.now() + 60_000,
            aud: MACHINE_LIVE_STREAM_RELAY_AUTHORIZATION_AUDIENCE_V1,
        },
        signature: {
            keyId: 'relay_key_1',
            alg: 'Ed25519',
            valueBase64Url: 'AbCdEf012_-',
        },
    };
}

describe('openMachineVitalsStream startup concurrency & credential sharing (W3-4)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.getActiveServerSnapshot.mockReturnValue({
            serverId: 'server-a',
            serverUrl: 'https://server-a.example.test',
            generation: 1,
        });
        mocks.getServerProfileById.mockReturnValue({
            id: 'server-a',
            serverUrl: 'https://server-a.example.test',
        });
        mocks.getCredentialsForServerUrl.mockResolvedValue({
            token: TOKEN_A,
            secret: Buffer.alloc(32, 7).toString('base64'),
        });
        mocks.captureAuthority.mockImplementation(async ({ scope, activeRequest }: {
            scope: unknown;
            activeRequest: (path: string, init?: RequestInit) => Promise<Response>;
        }) => ({
            scope,
            request: activeRequest,
            release: async () => undefined,
        }));
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('shares 1 credential lookup per stream open (no cross-open TTL cache) and runs relay socket, features, and source admission concurrently', async () => {
        const socketDeferred = createDeferred<{
            socketId: string;
            sendEnvelope: ReturnType<typeof vi.fn>;
            onSocketIdChange: () => () => void;
            onEnvelope: () => () => void;
            disconnect: ReturnType<typeof vi.fn>;
        }>();
        const featuresDeferred = createDeferred<FeaturesResponse>();
        const admissionDeferred = createDeferred<{ ok: true; sourceAdmission: MachineLiveStreamSourceAdmissionV1 }>();

        let socketStarted = false;
        let featuresStarted = false;
        let admissionStarted = false;
        mocks.resolveRelaySocket.mockImplementation(async () => {
            socketStarted = true;
            return await socketDeferred.promise;
        });
        mocks.getReadyServerFeatures.mockImplementation(async () => {
            featuresStarted = true;
            return await featuresDeferred.promise;
        });
        mocks.requestSourceAdmission.mockImplementation(async () => {
            admissionStarted = true;
            return await admissionDeferred.promise;
        });

        let capturedMintBody: Record<string, unknown> | undefined;
        vi.stubGlobal('fetch', vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
            const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
            capturedMintBody = body;
            const scope = body.scope as { streamId: string };
            return new Response(JSON.stringify({
                ok: true,
                relayAuthorization: createRelayAuthorization(scope.streamId, String(body.viewerSocketId)),
            }), { status: 200, headers: { 'content-type': 'application/json' } });
        }));

        const controller = new AbortController();
        mocks.startDaemonRelay.mockImplementation(async (input: { startRequest: { streamId: string } }) => {
            return { ok: true, streamId: input.startRequest.streamId };
        });

        const opening = openMachineVitalsStream({
            serverId: 'server-a',
            machineId: 'machine-1',
            view: 'overview',
            signal: controller.signal,
            onDispatched: () => {
                controller.abort();
            },
            onUpdate: () => undefined,
        });

        // Allow hop 1 (credential resolution) to settle and start hop 2.
        for (let i = 0; i < 6; i += 1) await Promise.resolve();

        expect(socketStarted).toBe(true);
        expect(featuresStarted).toBe(true);
        expect(admissionStarted).toBe(true);

        const sourceAdmission = createSourceAdmission();
        socketDeferred.resolve({
            socketId: 'viewer-socket-1',
            sendEnvelope: vi.fn(),
            onSocketIdChange: () => () => undefined,
            onEnvelope: () => () => undefined,
            disconnect: vi.fn(async () => undefined),
        });
        featuresDeferred.resolve(createFeatures());
        admissionDeferred.resolve({ ok: true, sourceAdmission });

        const outcome = await opening;
        expect(outcome).toEqual({ kind: 'closed', reasonCode: 'viewer_closed' });
        // Exactly 1 credential lookup for the entire stream open.
        expect(mocks.getCredentialsForServerUrl).toHaveBeenCalledTimes(1);
        // Preserves v2 personal source-admission and viewerSocketId binding.
        expect(capturedMintBody).toMatchObject({
            viewerSocketId: 'viewer-socket-1',
            sourceAdmission,
        });

        // A 2nd independent stream open performs its own fresh credential lookup (no cross-open TTL cache).
        mocks.resolveRelaySocket.mockResolvedValue({
            socketId: 'viewer-socket-2',
            sendEnvelope: vi.fn(),
            onSocketIdChange: () => () => undefined,
            onEnvelope: () => () => undefined,
            disconnect: vi.fn(async () => undefined),
        });
        mocks.getReadyServerFeatures.mockResolvedValue(createFeatures());
        mocks.requestSourceAdmission.mockResolvedValue({ ok: true, sourceAdmission });

        const controller2 = new AbortController();
        const outcome2 = await openMachineVitalsStream({
            serverId: 'server-a',
            machineId: 'machine-1',
            view: 'overview',
            signal: controller2.signal,
            onDispatched: () => {
                controller2.abort();
            },
            onUpdate: () => undefined,
        });
        expect(outcome2).toEqual({ kind: 'closed', reasonCode: 'viewer_closed' });
        expect(mocks.getCredentialsForServerUrl).toHaveBeenCalledTimes(2);
    });

    it('disconnects the relay socket if source admission rejects during parallel startup (no socket leak)', async () => {
        const disconnect = vi.fn(async () => undefined);
        mocks.resolveRelaySocket.mockResolvedValue({
            socketId: 'viewer-socket-leak-check',
            sendEnvelope: vi.fn(),
            onSocketIdChange: () => () => undefined,
            onEnvelope: () => () => undefined,
            disconnect,
        });
        mocks.getReadyServerFeatures.mockResolvedValue(createFeatures());
        mocks.requestSourceAdmission.mockRejectedValue(new Error('daemon source admission failed'));

        const outcome = await openMachineVitalsStream({
            serverId: 'server-a',
            machineId: 'machine-1',
            view: 'overview',
            onDispatched: () => undefined,
            onUpdate: () => undefined,
        });

        expect(outcome).toEqual({ kind: 'closed', reasonCode: 'live_stream_relay_start_failed' });
        expect(disconnect).toHaveBeenCalledTimes(1);
    });
});
