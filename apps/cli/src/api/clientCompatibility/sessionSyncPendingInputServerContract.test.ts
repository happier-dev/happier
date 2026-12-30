import { describe, expect, it, vi } from 'vitest';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import {
    MachineOperationProtocolCapabilitiesV1StoredReadSchema,
    MachineRuntimeFactsPublicationRequestV1Schema,
} from '@happier-dev/protocol/machines/operationProtocolCapabilitiesV1';

import { createSessionHostHomeFeatures, readSessionHostHomeFeatures } from '@/features/sessionHostHomeFeatures';

import {
    createSessionSyncPendingInputServerContractController,
    resolveMachineSessionInputAdmissionCapability,
    resolveMachinePendingResetStartCapability,
    resolveSessionServerCapabilities,
} from './sessionSyncPendingInputServerContract';

const releasedServerFeatures = {
    features: {
        sharing: {
            session: { enabled: true },
            public: { enabled: true },
            contentKeys: { enabled: true },
            pendingQueueV2: { enabled: true },
        },
    },
    capabilities: {},
};

function currentFeatures(session: Record<string, unknown>) {
    return {
        ...releasedServerFeatures,
        capabilities: { session },
    };
}

function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
    });
}

function createSocket() {
    return {
        connected: true,
        emitWithAck: vi.fn(),
    };
}

describe('Session server capability detection', () => {
    it('settles a redirect loop instead of scheduling another capability probe', async () => {
        const fetchImpl = vi.fn<typeof fetch>(async () => new Response(null, { status: 307,
            headers: { location: 'https://other.example.test/?credential=hidden' } }));
        const controller = createSessionSyncPendingInputServerContractController({
            serverUrl: 'https://home.example.test', token: 'fixture', fetchImpl,
        });
        const probe = { socket: createSocket(), sessionConnectionEpoch: 1, machineId: 'machine-fixture' };
        await expect(controller.resolve(probe)).rejects.toMatchObject({ code: 'credential_request_redirect_refused', retryable: false });
        await expect(controller.resolve(probe)).rejects.toMatchObject({ code: 'credential_request_redirect_refused', retryable: false });
        // Fetch's existing 20-hop budget permits 21 responses in one probe.
        expect(fetchImpl).toHaveBeenCalledTimes(21);
    });

    it('advertises reset start only when its owner is installed and the cached Home implements Pending V4', () => {
        const v4 = { status: 'ready' as const, features: FeaturesResponseSchema.parse(currentFeatures({ pendingInput: { protocolVersion: 4 } })) };
        const v3 = { status: 'ready' as const, features: FeaturesResponseSchema.parse(currentFeatures({ pendingInput: { protocolVersion: 3 } })) };
        expect(resolveMachinePendingResetStartCapability(v4, true)).toEqual({ protocolVersions: [1] });
        expect(resolveMachinePendingResetStartCapability(v4, false)).toBeUndefined();
        expect(resolveMachinePendingResetStartCapability(v3, true)).toBeUndefined();
        expect(resolveMachinePendingResetStartCapability(undefined, true)).toBeUndefined();
        expect(resolveMachinePendingResetStartCapability({ status: 'error', reason: 'network' }, true)).toBeUndefined();
    });
    it('publishes target Machine admission only for a cached Pending V3 server', () => {
        expect(resolveMachineSessionInputAdmissionCapability(undefined)).toEqual({ protocolVersions: [1] });
        expect(resolveMachineSessionInputAdmissionCapability({
            status: 'error',
            reason: 'network',
        } as never)).toEqual({ protocolVersions: [1] });
        expect(resolveMachineSessionInputAdmissionCapability({
            status: 'ready',
            features: currentFeatures({ pendingInput: { protocolVersion: 2 } }),
        } as never)).toEqual({ protocolVersions: [1] });
        expect(resolveMachineSessionInputAdmissionCapability({
            status: 'ready',
            features: currentFeatures({ pendingInput: { protocolVersion: 3 } }),
        } as never)).toEqual({ protocolVersions: [1, 2, 3] });
        expect(resolveMachineSessionInputAdmissionCapability({
            status: 'ready',
            features: currentFeatures({ pendingInput: { protocolVersion: 4 } }),
        } as never)).toEqual({ protocolVersions: [1, 2, 3] });
    });

    it('advertises pending native answers only with a compatible Home and the installed Session receiver', () => {
        const previousHome = { status: 'ready',
            features: FeaturesResponseSchema.parse(currentFeatures({ pendingInput: { protocolVersion: 5 } })) } as const;
        const currentHome = { status: 'ready',
            features: FeaturesResponseSchema.parse(currentFeatures({ pendingInput: { protocolVersion: 6 } })) } as const;
        expect(resolveMachineSessionInputAdmissionCapability(previousHome, true)).toEqual({ protocolVersions: [1, 2, 3] });
        expect(resolveMachineSessionInputAdmissionCapability(currentHome, false)).toEqual({ protocolVersions: [1, 2, 3] });
        expect(resolveMachineSessionInputAdmissionCapability(currentHome, true)).toEqual({ protocolVersions: [1, 2, 3, 4] });
    });

    it('publishes the installed native answer receiver alongside Session spawn support', () => {
        const home = { status: 'ready',
            features: FeaturesResponseSchema.parse(currentFeatures({ pendingInput: { protocolVersion: 6 } })) } as const;
        const capabilities = {
            sessionInputAdmission: resolveMachineSessionInputAdmissionCapability(home, true),
            sessionSpawn: { protocolVersions: [1] },
        };
        expect(MachineOperationProtocolCapabilitiesV1StoredReadSchema.parse(capabilities)).toMatchObject({
            sessionSpawn: capabilities.sessionSpawn,
        });
        const publication = { machineId: 'fresh-machine', capabilities };
        expect(MachineRuntimeFactsPublicationRequestV1Schema.safeParse(publication)).toEqual({
            success: true,
            data: publication,
        });
    });
    it('retains the target-aware Pending epoch separately from main support', () => {
        expect(resolveSessionServerCapabilities(currentFeatures({
            pendingInput: { protocolVersion: 3 },
        }))).toMatchObject({ pendingInput: 'v1', pendingInputProtocolVersion: 3 });
        expect(resolveSessionServerCapabilities(currentFeatures({
            pendingInput: { protocolVersion: 2 },
        }))).toMatchObject({ pendingInput: 'v1', pendingInputProtocolVersion: 2 });
    });
    it('detects Runtime Activity, Pending Input, and publisher authority independently', () => {
        expect(resolveSessionServerCapabilities(currentFeatures({
            runtimeActivity: { protocolVersion: 2 },
        }))).toEqual({
            runtimeActivity: 'v2',
            pendingInput: 'unsupported',
            publisherAuthority: 'unsupported',
        });
        expect(resolveSessionServerCapabilities(currentFeatures({
            pendingInput: { protocolVersion: 1 },
            publisherAuthority: { protocolVersion: 1 },
        }))).toEqual({
            runtimeActivity: 'unsupported',
            pendingInput: 'v1',
            pendingInputProtocolVersion: 1,
            publisherAuthority: 'v1',
        });
    });

    it('recognizes the exact released v0.2.1 feature shape as the legacy session contract', () => {
        expect(resolveSessionServerCapabilities(releasedServerFeatures)).toEqual({
            runtimeActivity: 'legacy',
            pendingInput: 'released_server_v0_2_1',
            publisherAuthority: 'unsupported',
        });
    });

    it('retains the connected Session’s last observed Home features across context exit and publication loss', async () => {
        const serverUrl = 'https://server.example';
        const serverId = 'home';
        const host = createSessionHostHomeFeatures();
        const attachment = new AbortController();
        const publish = host.hold(serverId, attachment.signal);
        const before = FeaturesResponseSchema.parse(currentFeatures({
            runtimeActivity: { protocolVersion: 2 },
            pendingInput: { protocolVersion: 1 },
        }));
        const after = FeaturesResponseSchema.parse(currentFeatures({}));
        const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse(currentFeatures({})));
        const controller = createSessionSyncPendingInputServerContractController({
            serverUrl, token: 'token', fetchImpl,
            readHomeFeaturesSnapshot: () => readSessionHostHomeFeatures(serverUrl),
        });
        const socket = createSocket();
        const probe = { sessionConnectionEpoch: 1, socket, machineId: 'machine' };

        publish(before);
        await expect(host.run(serverId, serverUrl, () => controller.resolve(probe)))
            .resolves.toMatchObject({ runtimeActivity: 'v2', pendingInput: 'v1' });
        expect(controller.getServerFeaturesSnapshot()).toMatchObject({ status: 'ready', features: before });

        host.run(serverId, serverUrl, () => {
            publish(after);
            expect(controller.getServerFeaturesSnapshot()).toMatchObject({ status: 'ready', features: after });
            publish(null);
            expect(controller.getServerFeaturesSnapshot()).toMatchObject({ status: 'ready', features: after });
        });
        attachment.abort();
        expect(controller.getServerFeaturesSnapshot()).toMatchObject({ status: 'ready', features: after });
        expect(fetchImpl).not.toHaveBeenCalled();

        socket.connected = false;
        expect(controller.getServerFeaturesSnapshot()).toBeUndefined();
    });

    it('uses one header-safe features request and never negotiates through socket ping', async () => {
        const socket = createSocket();
        const fetchImpl = vi.fn().mockResolvedValue(jsonResponse(currentFeatures({
            runtimeActivity: { protocolVersion: 2 },
            pendingInput: { protocolVersion: 1 },
            publisherAuthority: { protocolVersion: 1 },
        })));
        const controller = createSessionSyncPendingInputServerContractController({
            serverUrl: 'https://server.example/',
            token: 'token',
            fetchImpl,
        });

        await expect(controller.resolve({
            sessionConnectionEpoch: 7,
            socket,
            machineId: 'machine',
        })).resolves.toEqual({
            mode: 'session_sync_v3_publisher_authority_check_v1',
            pendingInputProtocolVersion: 1,
            runtimeActivity: 'v2',
            pendingInput: 'v1',
            publisherAuthority: 'v1',
            sessionConnectionEpoch: 7,
            socket,
        });
        expect(fetchImpl).toHaveBeenCalledWith(
            'https://server.example/v1/features',
            expect.objectContaining({
                method: 'GET',
                redirect: 'manual',
                headers: { Authorization: 'Bearer token' },
            }),
        );
        expect(socket.emitWithAck).not.toHaveBeenCalled();
    });

    it('keeps the connected publisher Session when a loaded Home answers within the normal Home read budget', async () => {
        vi.useFakeTimers();
        try {
            const socket = createSocket();
            const fetchImpl: typeof fetch = async (_url, init) => new Promise((resolve, reject) => {
                const signal = init?.signal;
                const answer = setTimeout(() => resolve(jsonResponse(currentFeatures({
                    runtimeActivity: { protocolVersion: 2 },
                    pendingInput: { protocolVersion: 6 },
                    publisherAuthority: { protocolVersion: 1 },
                }))), 6_500);
                signal?.addEventListener('abort', () => {
                    clearTimeout(answer);
                    reject(signal.reason);
                }, { once: true });
            });
            const controller = createSessionSyncPendingInputServerContractController({
                serverUrl: 'https://server.example', token: 'token', fetchImpl,
            });

            const result = controller.resolve({ sessionConnectionEpoch: 6, socket, machineId: 'managed-machine' });

            await vi.advanceTimersByTimeAsync(6_500);
            await expect(result).resolves.toMatchObject({
                mode: 'session_sync_v3_publisher_authority_check_v1',
                pendingInputProtocolVersion: 6,
                sessionConnectionEpoch: 6,
                socket,
            });
        } finally {
            vi.useRealTimers();
        }
    });

    it.each([401, 403])('classifies HTTP %s as authentication failure', async (status) => {
        const socket = createSocket();
        const controller = createSessionSyncPendingInputServerContractController({
            serverUrl: 'https://server.example',
            token: 'token',
            fetchImpl: vi.fn().mockResolvedValue(jsonResponse({}, status)),
        });

        await expect(controller.resolve({
            sessionConnectionEpoch: 1,
            socket,
            machineId: 'machine',
        })).resolves.toMatchObject({
            mode: 'auth_failed',
            runtimeActivity: 'indeterminate',
            pendingInput: 'indeterminate',
            publisherAuthority: 'indeterminate',
        });
    });

    it('retries a settled indeterminate result and invalidates without I/O', async () => {
        const socket = createSocket();
        const fetchImpl = vi.fn()
            .mockResolvedValueOnce(jsonResponse({}, 503))
            .mockResolvedValueOnce(jsonResponse(currentFeatures({
                runtimeActivity: { protocolVersion: 2 },
                pendingInput: { protocolVersion: 1 },
            })));
        const controller = createSessionSyncPendingInputServerContractController({
            serverUrl: 'https://server.example',
            token: 'token',
            fetchImpl,
        });
        const probe = { sessionConnectionEpoch: 1, socket, machineId: 'machine' };

        await expect(controller.resolve(probe)).resolves.toMatchObject({ mode: 'indeterminate' });
        await expect(controller.resolve(probe)).resolves.toMatchObject({
            mode: 'session_sync_v2_pending_input_v1',
            runtimeActivity: 'v2',
            pendingInput: 'v1',
        });
        fetchImpl.mockClear();
        expect(controller.invalidate({ sessionConnectionEpoch: 1, socket })).toMatchObject({
            mode: 'indeterminate',
            runtimeActivity: 'indeterminate',
            pendingInput: 'indeterminate',
            publisherAuthority: 'indeterminate',
        });
        expect(fetchImpl).not.toHaveBeenCalled();
    });
});
