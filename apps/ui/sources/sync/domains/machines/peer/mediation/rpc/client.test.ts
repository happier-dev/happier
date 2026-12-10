import { describe, expect, it, vi } from 'vitest';
import { readRpcRequestDisposition } from '@happier-dev/sync-client';

import {
    RPC_METHODS,
    SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS,
} from '@happier-dev/protocol/rpc';
import { RpcError } from '@happier-dev/protocol/rpcErrors';

async function importClient() {
    return await import('./client').catch((error: unknown) => ({ importError: error }));
}

describe('machineRpcWithPeerMediationRoute', () => {
    it('keeps contribution-registry admission available through the Home when loopback is unreachable', async () => {
        const { machineRpcWithPeerMediationRoute } = await import('./client');
        const method = RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE;
        const key = Buffer.from(new Uint8Array(32).fill(1)).toString('base64url');
        const signature = Buffer.from(new Uint8Array(64).fill(2)).toString('base64url');
        const projection = { protocolVersion: 1, projection: {
            v: 2, generation: 1, familiesById: {}, agentsById: {}, installedPackagesById: {},
            actionsById: {}, resourcesById: {}, settingsById: {}, diagnostics: [],
        } };
        // Endpoint discovery and HTTP are network boundaries. The method policy and client stay real.
        const resolveDirectRoute = vi.fn(async () => ({ kind: 'selected' as const, receipt: 'peer.route.selected' as const,
            endpoint: { url: 'http://127.0.0.1:3000', endpointFingerprint: 'endpoint_1' },
            grant: { payload: { v: 2 as const, grantId: 'grant_1', accountId: 'account_1', machineId: 'machine_1',
                flowKind: 'machine_rpc' as const, routeKind: 'loopback_direct' as const,
                scope: { kind: 'machine_rpc' as const, rpcScopeId: 'scope_1', allowedMethods: [method], maxIdleMs: 10_000 },
                iat: 1_000, exp: 601_000, aud: 'happier-daemon-route-grant' as const, endpointFingerprint: 'endpoint_1',
                proofKind: 'ephemeral_ed25519' as const, ephemeralPublicKeyBase64Url: key },
                signature: { keyId: 'key_1', alg: 'Ed25519' as const, valueBase64Url: signature } },
            proof: { v: 2 as const, kind: 'ephemeral_ed25519' as const, signedGrantDigestBase64Url: key,
                nonceBase64Url: Buffer.from(new Uint8Array(16).fill(3)).toString('base64url'), signatureBase64Url: signature },
        }));
        const postDirect = vi.fn(async (input: { onDispatched?: () => void }) => {
            input.onDispatched?.();
            throw new TypeError('Failed to fetch');
        });
        const payload = { machineId: 'machine_1', selection: 'agents' as const };
        const serverFallback = vi.fn(async () => projection);
        await expect(machineRpcWithPeerMediationRoute({
            serverId: 'server_1', accountId: 'account_1', machineId: 'machine_1', method, payload,
            resolveDirectRoute, postDirect, serverFallback,
        })).resolves.toEqual(projection);
        // Admission must not issue an uncertain direct call before choosing the proven Home route.
        expect(postDirect).not.toHaveBeenCalled();
        expect(serverFallback).toHaveBeenCalledWith(expect.objectContaining({
            serverId: 'server_1', accountId: 'account_1', machineId: 'machine_1', method, payload,
        }));
    });
    it.each([RPC_METHODS.DAEMON_LIVE_STREAM_RELAY_START, RPC_METHODS.DAEMON_BROWSER_VIEW_LIST,
        RPC_METHODS.DAEMON_BROWSER_CONTROL_DISPATCH])('uses direct delivery for a legacy live-viewer %s grant and preserves signed automation authority', async (method) => {
        const { machineRpcWithPeerMediationRoute } = await import('./client');
        const key = Buffer.from(new Uint8Array(32).fill(1)).toString('base64url');
        const signature = Buffer.from(new Uint8Array(64).fill(2)).toString('base64url');
        const route = { kind: 'selected' as const, receipt: 'peer.route.selected' as const,
            endpoint: { url: 'http://127.0.0.1:3000', endpointFingerprint: 'endpoint_1' },
            grant: { payload: { v: 2 as const, grantId: 'grant_v2', accountId: 'account_1', machineId: 'machine_1',
                flowKind: 'machine_rpc' as const, routeKind: 'loopback_direct' as const,
                scope: { kind: 'machine_rpc' as const, rpcScopeId: 'rpc_1', allowedMethods: [method], maxIdleMs: 10_000 },
                iat: 1_000, exp: 601_000, aud: 'happier-daemon-route-grant' as const, endpointFingerprint: 'endpoint_1',
                proofKind: 'ephemeral_ed25519' as const, ephemeralPublicKeyBase64Url: key },
                signature: { keyId: 'key_1', alg: 'Ed25519' as const, valueBase64Url: signature } },
            proof: { v: 2 as const, kind: 'ephemeral_ed25519' as const, signedGrantDigestBase64Url: key,
                nonceBase64Url: Buffer.from(new Uint8Array(16).fill(3)).toString('base64url'), signatureBase64Url: signature } };
        const serverFallback = vi.fn(async () => ({ started: 'relay' }));
        const postDirect = vi.fn(async (_input: { onDispatched?: () => void }) => ({ v: 2 as const, ok: true as const,
            receipt: 'peer.rpc.direct_call_succeeded' as const, requestId: 'request_v2', method,
            routeKind: 'loopback_direct' as const, result: { started: 'direct' } }));
        const input = { machineId: 'machine_1', method, payload: { streamId: 'stream_1' },
            postDirect, serverFallback, createRequestId: () => 'request_v2' };
        await expect(machineRpcWithPeerMediationRoute({ ...input, resolveDirectRoute: async () => route })).resolves.toEqual({ started: 'direct' });
        expect(serverFallback).not.toHaveBeenCalled();
        expect(postDirect).toHaveBeenLastCalledWith(expect.objectContaining({
            request: expect.objectContaining({ grant: route.grant }),
        }));
        const signedAuthorityRoute = { ...route, grant: { ...route.grant,
            payload: { ...route.grant.payload, callerAuthority: 'account_automation' as const } } };
        await expect(machineRpcWithPeerMediationRoute({ ...input, resolveDirectRoute: async () => signedAuthorityRoute })).resolves.toEqual({ started: 'direct' });
        expect(serverFallback).not.toHaveBeenCalled();
        expect(postDirect).toHaveBeenLastCalledWith(expect.objectContaining({
            request: expect.objectContaining({ grant: signedAuthorityRoute.grant }),
        }));
    });
    it('uses confidential direct delivery without payload receipts or an issued fallback', async () => {
        const module = await import('./client');
        const secret = 'd26-recognizable-private-value';
        const method = 'daemon.approval.request.secretContinue.v1';
        const publicKey = Buffer.from(new Uint8Array(32).fill(1)).toString('base64url');
        const signature = Buffer.from(new Uint8Array(64).fill(2)).toString('base64url');
        const recordReceipt = vi.fn();
        const serverFallback = vi.fn(async () => ({ status: 'filled', code: 'filled' }));
        const route = { kind: 'selected' as const, receipt: 'peer.route.selected' as const,
            endpoint: { url: 'http://127.0.0.1:3000', endpointFingerprint: 'endpoint_1' },
            grant: { payload: { v: 2 as const, grantId: 'grant_v2', accountId: 'account_1', machineId: 'machine_1',
                callerAuthority: 'present_user' as const, flowKind: 'machine_rpc' as const, routeKind: 'loopback_direct' as const,
                scope: { kind: 'machine_rpc' as const, rpcScopeId: 'rpc_1', allowedMethods: [method], maxIdleMs: 10_000 },
                iat: 1_000, exp: 601_000, aud: 'happier-daemon-route-grant' as const, endpointFingerprint: 'endpoint_1',
                proofKind: 'ephemeral_ed25519' as const, ephemeralPublicKeyBase64Url: publicKey },
                signature: { keyId: 'key_1', alg: 'Ed25519' as const, valueBase64Url: signature } },
            proof: { v: 2 as const, kind: 'ephemeral_ed25519' as const, signedGrantDigestBase64Url: publicKey,
                nonceBase64Url: Buffer.from(new Uint8Array(16).fill(3)).toString('base64url'), signatureBase64Url: signature } };
        const postDirect = vi.fn(async (_input: { request: unknown }) => ({ v: 2 as const, ok: false as const,
            receipt: 'peer.rpc.fell_back_to_server' as const, requestId: 'request_v2', method, reasonCode: 'handler_unavailable' as const }));
        await expect(module.machineRpcWithPeerMediationRoute({ machineId: 'machine_1', method,
            payload: { choice: { kind: 'once', value: secret } }, resolveDirectRoute: async () => route,
            postDirect, serverFallback, recordReceipt, createRequestId: () => 'request_v2' })).rejects.toMatchObject({ code: 'outcome_uncertain' });
        expect(postDirect).toHaveBeenCalledOnce();
        expect(serverFallback).not.toHaveBeenCalled();
        expect(JSON.stringify(recordReceipt.mock.calls)).not.toContain(secret);
        expect(recordReceipt).not.toHaveBeenCalled();
        expect(postDirect.mock.calls[0]?.[0]).not.toHaveProperty('request.commandReceipt');

        const { callerAuthority: _authority, ...oldGrantPayload } = route.grant.payload;
        postDirect.mockClear();
        await expect(module.machineRpcWithPeerMediationRoute({ machineId: 'machine_1', method,
            payload: { choice: { kind: 'once', value: secret } },
            resolveDirectRoute: async () => ({ ...route, grant: { ...route.grant, payload: oldGrantPayload } }),
            postDirect, serverFallback, recordReceipt })).resolves.toEqual({ status: 'filled', code: 'filled' });
        expect(postDirect).not.toHaveBeenCalled();
        expect(recordReceipt).not.toHaveBeenCalled();
    });
    it('uses server fallback without attempting direct transport for server-required methods', async () => {
        const module = await importClient();
        expect(module).toHaveProperty('machineRpcWithPeerMediationRoute');
        if ('importError' in module) throw module.importError;

        const postDirect = vi.fn();
        const serverFallback = vi.fn(async () => ({ routed: 'server' }));

        const result = await module.machineRpcWithPeerMediationRoute({
            serverId: 'server_1',
            accountId: 'account_1',
            machineId: 'machine_1',
            method: RPC_METHODS.SPAWN_HAPPY_SESSION,
            payload: { prompt: 'hello' },
            resolveDirectRoute: async () => {
                throw new Error('direct route should not be resolved');
            },
            postDirect,
            serverFallback,
            recordReceipt: vi.fn(),
        });

        expect(result).toEqual({ routed: 'server' });
        expect(postDirect).not.toHaveBeenCalled();
        expect(serverFallback).toHaveBeenCalledWith(expect.objectContaining({
            accountId: 'account_1',
            reasonCode: 'server_required',
        }));
    });

    it('preserves server fallback authorization for server-required session-write methods', async () => {
        const module = await importClient();
        expect(module).toHaveProperty('machineRpcWithPeerMediationRoute');
        if ('importError' in module) throw module.importError;

        const authorization = {
            kind: SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS.SESSION_WRITE,
            sessionId: 'session_1',
        } as const;
        const serverFallback = vi.fn(async () => ({ routed: 'server' }));

        const result = await module.machineRpcWithPeerMediationRoute({
            serverId: 'server_1',
            machineId: 'machine_1',
            method: RPC_METHODS.DAEMON_SESSION_RUNNER_RESTART,
            payload: { sessionId: 'session_1' },
            authorization,
            resolveDirectRoute: async () => {
                throw new Error('direct route should not be resolved');
            },
            postDirect: vi.fn(),
            serverFallback,
            recordReceipt: vi.fn(),
        });

        expect(result).toEqual({ routed: 'server' });
        expect(serverFallback).toHaveBeenCalledWith(expect.objectContaining({
            authorization,
            reasonCode: 'server_required',
        }));
    });

    it('falls back to the encrypted server route when direct route prerequisites fail', async () => {
        const module = await importClient();
        expect(module).toHaveProperty('machineRpcWithPeerMediationRoute');
        if ('importError' in module) throw module.importError;

        const recordReceipt = vi.fn();
        const result = await module.machineRpcWithPeerMediationRoute({
            serverId: 'server_1',
            machineId: 'machine_1',
            method: RPC_METHODS.DAEMON_MEMORY_STATUS,
            payload: { includeWorkers: true },
            resolveDirectRoute: async () => ({
                kind: 'fallback',
                receipt: 'peer.route.fallback',
                reasonCode: 'grant_missing',
            }),
            postDirect: vi.fn(),
            serverFallback: async () => ({ routed: 'server' }),
            recordReceipt,
        });

        expect(result).toEqual({ routed: 'server' });
        expect(recordReceipt).toHaveBeenCalledWith(expect.objectContaining({
            receipt: 'peer.route.fallback',
            reasonCode: 'grant_missing',
        }));
    });

    it('preserves peer-route signing capability details through server fallback', async () => {
        const module = await importClient();
        if ('importError' in module) throw module.importError;
        const serverFallback = vi.fn(async () => ({ routed: 'server' }));

        await module.machineRpcWithPeerMediationRoute({
            serverId: 'server_1',
            machineId: 'machine_1',
            method: RPC_METHODS.DAEMON_MEMORY_STATUS,
            payload: { includeWorkers: true },
            resolveDirectRoute: async () => ({
                kind: 'fallback',
                receipt: 'peer.route.fallback',
                reasonCode: 'peer_route_signing_identity_unavailable',
                requiredCapability: 'peer_route_signing_identity_v1',
            }),
            postDirect: vi.fn(),
            serverFallback,
        });

        expect(serverFallback).toHaveBeenCalledWith(expect.objectContaining({
            reasonCode: 'peer_route_signing_identity_unavailable',
            requiredCapability: 'peer_route_signing_identity_v1',
        }));
    });

    it('does not use server fallback for daemon voice audio when relay fallback is disabled by policy', async () => {
        const module = await importClient();
        expect(module).toHaveProperty('machineRpcWithPeerMediationRoute');
        if ('importError' in module) throw module.importError;

        const serverFallback = vi.fn(async () => ({ routed: 'server' }));
        const recordReceipt = vi.fn();

        await expect(module.machineRpcWithPeerMediationRoute({
            serverId: 'server_1',
            machineId: 'machine_1',
            method: RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_STREAM_CHUNK,
            payload: {
                v: 1,
                streamId: 'stream_1',
                generation: 1,
                seq: 1,
                pcm16Base64: 'AA==',
            },
            resolveDirectRoute: async () => ({
                kind: 'fallback',
                receipt: 'peer.route.fallback',
                reasonCode: 'grant_missing',
            }),
            postDirect: vi.fn(),
            serverFallback,
            recordReceipt,
        })).rejects.toMatchObject({
            code: 'MACHINE_RPC_RELAY_FALLBACK_DISABLED',
            reasonCode: 'relay_disabled_by_policy',
        });

        expect(serverFallback).not.toHaveBeenCalled();
        expect(recordReceipt).toHaveBeenCalledWith(expect.objectContaining({
            receipt: 'peer.route.fallback',
            reasonCode: 'grant_missing',
        }));
        expect(recordReceipt).toHaveBeenCalledWith(expect.objectContaining({
            receipt: 'peer.rpc.fell_back_to_server',
            reasonCode: 'relay_disabled_by_policy',
        }));
    });

    it('uses server fallback for daemon voice audio only when relay fallback is explicitly allowed with caps', async () => {
        const module = await importClient();
        expect(module).toHaveProperty('machineRpcWithPeerMediationRoute');
        if ('importError' in module) throw module.importError;

        const serverFallback = vi.fn(async () => ({ routed: 'server' }));

        const result = await module.machineRpcWithPeerMediationRoute({
            serverId: 'server_1',
            machineId: 'machine_1',
            method: RPC_METHODS.DAEMON_VOICE_INFERENCE_STT_STREAM_CHUNK,
            payload: {
                v: 1,
                streamId: 'stream_1',
                generation: 1,
                seq: 1,
                pcm16Base64: 'AA==',
            },
            resolveDirectRoute: async () => ({
                kind: 'fallback',
                receipt: 'peer.route.fallback',
                reasonCode: 'grant_missing',
            }),
            postDirect: vi.fn(),
            serverFallback,
            resolveRelayFallback: () => ({
                ok: true,
                routeKind: 'server_relay',
                caps: {
                    maxBitrateBps: 128_000,
                    maxFramesPerSecond: 50,
                    maxFrameBytes: 8_192,
                    maxDurationMs: 60_000,
                    maxTotalBytes: 960_000,
                    maxConcurrentStreamsPerAccount: 2,
                    maxConcurrentStreamsPerSocket: 1,
                    maxConcurrentStreamsPerMachine: 2,
                },
                policy: {
                    flowKind: 'daemon_voice_audio',
                    defaultSharedServerMode: 'disabled',
                    authorizationRequired: true,
                    relayCapsRequired: true,
                    meteringRequired: true,
                    lifecycleReceiptRequired: true,
                    capProfile: 'machine_live_stream_relay_caps_v1',
                },
            }),
        });

        expect(result).toEqual({ routed: 'server' });
        expect(serverFallback).toHaveBeenCalledWith(expect.objectContaining({
            reasonCode: 'grant_missing',
        }));
    });

    it('returns direct results and records route and RPC success receipts', async () => {
        const module = await importClient();
        expect(module).toHaveProperty('machineRpcWithPeerMediationRoute');
        if ('importError' in module) throw module.importError;

        const recordReceipt = vi.fn();
        const result = await module.machineRpcWithPeerMediationRoute({
            serverId: 'server_1',
            machineId: 'machine_1',
            method: RPC_METHODS.DAEMON_MEMORY_STATUS,
            payload: { includeWorkers: true },
            resolveDirectRoute: async () => ({
                kind: 'selected',
                receipt: 'peer.route.selected',
                endpoint: {
                    url: 'http://127.0.0.1:3000',
                    endpointFingerprint: 'endpoint_1',
                },
                grant: {
                    payload: {
                        v: 2,
                        grantId: 'grant_1',
                        accountId: 'account_1',
                        machineId: 'machine_1',
                        flowKind: 'machine_rpc',
                        routeKind: 'loopback_direct',
                        scope: {
                            kind: 'machine_rpc',
                            rpcScopeId: 'rpc_scope_1',
                            allowedMethods: [RPC_METHODS.DAEMON_MEMORY_STATUS],
                            maxIdleMs: 10_000,
                        },
                        iat: 1_000,
                        exp: 601_000,
                        aud: 'happier-daemon-route-grant',
                        endpointFingerprint: 'endpoint_1',
                        proofKind: 'ephemeral_ed25519',
                        ephemeralPublicKeyBase64Url: Buffer.from(new Uint8Array(32).fill(1)).toString('base64url'),
                    },
                    signature: {
                        keyId: 'key_1',
                        alg: 'Ed25519',
                        valueBase64Url: 'AbCdEf012_-',
                    },
                },
                proof: {
                    v: 2, kind: 'ephemeral_ed25519',
                    signedGrantDigestBase64Url: Buffer.from(new Uint8Array(32).fill(1)).toString('base64url'),
                    nonceBase64Url: 'nonce_1',
                    signatureBase64Url: 'AbCdEf012_-',
                },
            }),
            postDirect: async () => ({
                v: 2,
                ok: true,
                receipt: 'peer.rpc.direct_call_succeeded',
                requestId: 'request_1',
                method: RPC_METHODS.DAEMON_MEMORY_STATUS,
                routeKind: 'loopback_direct',
                result: { routed: 'direct' },
            }),
            serverFallback: async () => {
                throw new Error('server route should not be used');
            },
            recordReceipt,
            createRequestId: () => 'request_1',
        });

        expect(result).toEqual({ routed: 'direct' });
        expect(recordReceipt).toHaveBeenCalledWith(expect.objectContaining({
            receipt: 'peer.route.selected',
        }));
        expect(recordReceipt).toHaveBeenCalledWith(expect.objectContaining({
            receipt: 'peer.rpc.direct_call_succeeded',
        }));
    });

    it('posts an ephemeral V2 route to the strict V2 RPC path', async () => {
        const module = await importClient();
        if ('importError' in module) throw module.importError;
        const postDirect = vi.fn(async (input: { request: { requestId: string; method: string } }) => ({
            v: 2 as const,
            ok: true as const,
            receipt: 'peer.rpc.direct_call_succeeded' as const,
            requestId: input.request.requestId,
            method: input.request.method,
            routeKind: 'loopback_direct' as const,
            result: { routed: 'direct-v2' },
        }));
        const publicKey = Buffer.from(new Uint8Array(32).fill(1)).toString('base64url');
        const signature = Buffer.from(new Uint8Array(64).fill(2)).toString('base64url');

        const result = await module.machineRpcWithPeerMediationRoute({
            machineId: 'machine_1',
            method: RPC_METHODS.DAEMON_MEMORY_STATUS,
            payload: { includeWorkers: true },
            resolveDirectRoute: async () => ({
                kind: 'selected',
                receipt: 'peer.route.selected',
                endpoint: { url: 'http://127.0.0.1:3000', endpointFingerprint: 'endpoint_1' },
                grant: {
                    payload: {
                        v: 2, grantId: 'grant_v2', accountId: 'account_1', machineId: 'machine_1',
                        flowKind: 'machine_rpc', routeKind: 'loopback_direct',
                        scope: { kind: 'machine_rpc', rpcScopeId: 'rpc_1', allowedMethods: [RPC_METHODS.DAEMON_MEMORY_STATUS], maxIdleMs: 10_000 },
                        iat: 1_000, exp: 601_000, aud: 'happier-daemon-route-grant', endpointFingerprint: 'endpoint_1',
                        proofKind: 'ephemeral_ed25519', ephemeralPublicKeyBase64Url: publicKey,
                    },
                    signature: { keyId: 'key_1', alg: 'Ed25519', valueBase64Url: signature },
                },
                proof: {
                    v: 2, kind: 'ephemeral_ed25519', signedGrantDigestBase64Url: publicKey,
                    nonceBase64Url: Buffer.from(new Uint8Array(16).fill(3)).toString('base64url'), signatureBase64Url: signature,
                },
            }),
            postDirect,
            serverFallback: async () => { throw new Error('server route should not be used'); },
            createRequestId: () => 'request_v2',
        });

        expect(result).toEqual({ routed: 'direct-v2' });
        expect(postDirect).toHaveBeenCalledWith(expect.objectContaining({
            url: 'http://127.0.0.1:3000/peer-mediation/v2/rpc',
            request: expect.objectContaining({ v: 2, proof: expect.objectContaining({ v: 2 }) }),
        }));
    });

    it.each([RPC_METHODS.DAEMON_MEMORY_STATUS, RPC_METHODS.DAEMON_BROWSER_CONTROL_DISPATCH])('falls back for read identity failures and preserves mutation uncertainty: %s', async (method) => {
        const module = await importClient();
        expect(module).toHaveProperty('machineRpcWithPeerMediationRoute');
        if ('importError' in module) throw module.importError;

        const recordReceipt = vi.fn();
        const serverFallback = vi.fn(async () => ({ routed: 'server' }));

        const result = await module.machineRpcWithPeerMediationRoute({
            serverId: 'server_1',
            machineId: 'machine_1',
            method,
            payload: { includeWorkers: true },
            resolveDirectRoute: async () => ({
                kind: 'selected',
                receipt: 'peer.route.selected',
                endpoint: {
                    url: 'http://127.0.0.1:3000',
                    endpointFingerprint: 'endpoint_1',
                },
                grant: {
                    payload: {
                        v: 2,
                        grantId: 'grant_1',
                        accountId: 'account_1',
                        machineId: 'machine_1',
                        flowKind: 'machine_rpc',
                        routeKind: 'loopback_direct',
                        scope: {
                            kind: 'machine_rpc',
                            rpcScopeId: 'rpc_scope_1',
                            allowedMethods: [method],
                            maxIdleMs: 10_000,
                        },
                        iat: 1_000,
                        exp: 601_000,
                        aud: 'happier-daemon-route-grant',
                        endpointFingerprint: 'endpoint_1',
                        proofKind: 'ephemeral_ed25519',
                        ephemeralPublicKeyBase64Url: Buffer.from(new Uint8Array(32).fill(1)).toString('base64url'),
                    },
                    signature: {
                        keyId: 'key_1',
                        alg: 'Ed25519',
                        valueBase64Url: 'AbCdEf012_-',
                    },
                },
                proof: {
                    v: 2, kind: 'ephemeral_ed25519',
                    signedGrantDigestBase64Url: Buffer.from(new Uint8Array(32).fill(1)).toString('base64url'),
                    nonceBase64Url: 'nonce_1',
                    signatureBase64Url: 'AbCdEf012_-',
                },
            }),
            postDirect: async () => ({
                v: 2,
                ok: true,
                receipt: 'peer.rpc.direct_call_succeeded',
                requestId: 'request_1',
                method: RPC_METHODS.CAPABILITIES_DESCRIBE,
                routeKind: 'loopback_direct',
                result: { routed: 'direct' },
            }),
            serverFallback,
            recordReceipt,
            createRequestId: () => 'request_1',
        }).catch((error: unknown) => error);

        if (method === RPC_METHODS.DAEMON_MEMORY_STATUS) {
            expect(result).toEqual({ routed: 'server' });
            expect(serverFallback).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ reasonCode: 'direct_response_identity_mismatch' }));
        } else {
            expect(readRpcRequestDisposition(result)).toBe('outcomeUnknown');
            expect(serverFallback).not.toHaveBeenCalled();
        }
    });

    it('uses Home for a read failure bound to another direct request', async () => {
        const module = await importClient();
        expect(module).toHaveProperty('machineRpcWithPeerMediationRoute');
        if ('importError' in module) throw module.importError;

        const recordReceipt = vi.fn();
        const serverFallback = vi.fn(async () => ({ routed: 'server' }));

        const result = await module.machineRpcWithPeerMediationRoute({
            serverId: 'server_1',
            machineId: 'machine_1',
            method: RPC_METHODS.DAEMON_MEMORY_STATUS,
            payload: { includeWorkers: true },
            resolveDirectRoute: async () => ({
                kind: 'selected',
                receipt: 'peer.route.selected',
                endpoint: {
                    url: 'http://127.0.0.1:3000',
                    endpointFingerprint: 'endpoint_1',
                },
                grant: {
                    payload: {
                        v: 2,
                        grantId: 'grant_1',
                        accountId: 'account_1',
                        machineId: 'machine_1',
                        flowKind: 'machine_rpc',
                        routeKind: 'loopback_direct',
                        scope: {
                            kind: 'machine_rpc',
                            rpcScopeId: 'rpc_scope_1',
                            allowedMethods: [RPC_METHODS.DAEMON_MEMORY_STATUS],
                            maxIdleMs: 10_000,
                        },
                        iat: 1_000,
                        exp: 601_000,
                        aud: 'happier-daemon-route-grant',
                        endpointFingerprint: 'endpoint_1',
                        proofKind: 'ephemeral_ed25519',
                        ephemeralPublicKeyBase64Url: Buffer.from(new Uint8Array(32).fill(1)).toString('base64url'),
                    },
                    signature: {
                        keyId: 'key_1',
                        alg: 'Ed25519',
                        valueBase64Url: 'AbCdEf012_-',
                    },
                },
                proof: {
                    v: 2, kind: 'ephemeral_ed25519',
                    signedGrantDigestBase64Url: Buffer.from(new Uint8Array(32).fill(1)).toString('base64url'),
                    nonceBase64Url: 'nonce_1',
                    signatureBase64Url: 'AbCdEf012_-',
                },
            }),
            postDirect: async () => ({
                v: 2,
                ok: false,
                receipt: 'peer.rpc.fell_back_to_server',
                requestId: 'other_request',
                method: RPC_METHODS.DAEMON_MEMORY_STATUS,
                reasonCode: 'grant_revoked',
            }),
            serverFallback,
            recordReceipt,
            createRequestId: () => 'request_1',
        }).catch((error: unknown) => error);

        expect(result).toEqual({ routed: 'server' });
        expect(serverFallback).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ reasonCode: 'direct_response_identity_mismatch' }));
    });

    it.each([
        {
            label: 'uncoded ReferenceError surfaces as internal_error instead of target_unavailable',
            thrown: new ReferenceError('private-value-must-not-escape'),
            aborted: false,
            expectedCode: 'internal_error',
            expectedRpcErrorCode: undefined,
            expectedErrorClass: 'Error',
            expectedCauseCode: null,
        },
        {
            label: 'aborted pre-dispatch surfaces as cancelled',
            thrown: Object.assign(new Error('private-value-must-not-escape'), { name: 'AbortError' }),
            aborted: true,
            expectedCode: 'cancelled',
            expectedRpcErrorCode: undefined,
            expectedErrorClass: 'AbortError',
            expectedCauseCode: null,
        },
        {
            label: 'typed refusal preserves its code',
            thrown: Object.assign(new Error('private-value-must-not-escape'), { code: 'machine_inventory_unavailable' }),
            aborted: false,
            expectedCode: 'machine_inventory_unavailable',
            expectedRpcErrorCode: undefined,
            expectedErrorClass: 'Error',
            expectedCauseCode: null,
        },
        {
            label: 'typed RpcError preserves both code and rpcErrorCode',
            thrown: new RpcError('private-value-must-not-escape', 'MACHINE_ENCRYPTION_UNAVAILABLE'),
            aborted: false,
            expectedCode: 'MACHINE_ENCRYPTION_UNAVAILABLE',
            expectedRpcErrorCode: 'MACHINE_ENCRYPTION_UNAVAILABLE',
            expectedErrorClass: 'RpcError',
            expectedCauseCode: 'MACHINE_ENCRYPTION_UNAVAILABLE',
        },
    ])('confidential pre-dispatch $label without leaking raw message', async ({
        thrown,
        aborted,
        expectedCode,
        expectedRpcErrorCode,
        expectedErrorClass,
        expectedCauseCode,
    }) => {
        const module = await importClient();
        if ('importError' in module) throw module.importError;
        const controller = aborted ? new AbortController() : undefined;
        controller?.abort();

        const caught = await module.machineRpcWithPeerMediationRoute({
            serverId: 'server_1',
            accountId: 'account_1',
            machineId: 'machine_1',
            method: RPC_METHODS.APPROVAL_REQUEST_SECRET_CONTINUE,
            payload: { choice: { kind: 'once', value: 'private-value-must-not-escape' } },
            signal: controller?.signal,
            resolveDirectRoute: async () => ({
                kind: 'fallback',
                receipt: 'peer.route.fallback',
                reasonCode: 'loopback_locality_unproven',
            }),
            postDirect: vi.fn(),
            serverFallback: async () => {
                throw thrown;
            },
        }).catch((error: unknown) => error);

        expect(caught).toBeInstanceOf(Error);
        expect(caught).toMatchObject({
            code: expectedCode,
            message: expectedCode,
            failureCause: {
                phase: 'machine.rpc.route',
                errorClass: expectedErrorClass,
                errorCode: expectedCauseCode,
                httpStatus: null,
            },
        });
        if (expectedRpcErrorCode !== undefined) {
            expect(caught).toMatchObject({ rpcErrorCode: expectedRpcErrorCode });
        }
        expect(readRpcRequestDisposition(caught)).toBe('notSent');
        expect(JSON.stringify(caught)).not.toContain('private-value-must-not-escape');
        expect((caught as Error).message).not.toContain('private-value-must-not-escape');
    });
});
