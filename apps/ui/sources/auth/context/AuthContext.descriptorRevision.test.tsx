import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { createRootLayoutFeaturesResponse, renderScreen, standardCleanup } from '@/dev/testkit';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';

// Keep the real Home publisher, credential owner, connection manager and Sync.
// Only external Socket.IO, secure storage and native crypto SDKs are adapted.
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
vi.mock('@more-tech/react-native-libsodium', () => import('libsodium-wrappers'));
vi.mock('@/platform/cryptoRandom', () => import('@/platform/cryptoRandom.node'));
vi.mock('@/platform/digest', () => import('@/platform/digest.node'));
vi.mock('@/platform/hmacSha512', () => import('@/platform/hmacSha512.node'));
vi.mock('@/platform/randomUUID', () => import('@/platform/randomUUID.node'));
const secureStore = vi.hoisted(() => new Map<string, string>());
vi.mock('expo-secure-store', () => ({
    getItemAsync: async (key: string) => secureStore.get(key) ?? null,
    setItemAsync: async (key: string, value: string) => { secureStore.set(key, value); },
    deleteItemAsync: async (key: string) => { secureStore.delete(key); },
}));

const { AuthProvider, getCurrentAuth } = await import('./AuthContext');
const profiles = await import('@/sync/domains/server/serverProfiles');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const connection = await import('@/sync/runtime/orchestration/connectionManager');
let restored: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
const previousStorageScope = process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE;

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(async () => {
    standardCleanup();
    await connection.disconnectActiveServerConnection();
    await restored?.dispose();
    restored = undefined;
    secureStore.clear();
    profiles.resetServerProfilesRuntimeForTests({ preserveGenerations: true });
    if (previousStorageScope === undefined) delete process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE;
    else process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = previousStorageScope;
});

describe('AuthContext descriptor publication', () => {
    it.each(['accepted', 'declined', 'inactive', 'identity_mismatch'] as const)(
        'keeps the mounted Account and follows only an adopted address for the focused Home (%s)',
        async (decision) => {
            const endpoint = `https://address-${decision}.test`;
            const alternate = `https://alternate-${decision}.test`;
            const identity = `srv_address_${decision}`;
            const movedIdentity = decision === 'inactive' ? 'srv_inactive_address' : identity;
            const canonical = decision === 'inactive' ? 'https://inactive-address.test' : endpoint;
            const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'address-account' })).toString('base64url')}.signature`,
                secret: Buffer.alloc(32, 8).toString('base64url') };
            const currentness = createAccountEncryptionCurrentnessFixtureForCredentials(credentials);
            const signedRequestsAtAlternate: string[] = [];
            const descriptor = { v: 1 as const, homeServerIdentityId: movedIdentity, canonicalServerUrl: canonical, revision: 1,
                endpoints: [{ kind: 'https' as const, url: endpoint }] };
            const { resolveHomeConnectionAddress } = await import('@/sync/domains/server/homeAddressSelection');
            const { connectHomeAtAddress } = await import('@/sync/ops/home/connectHomeAtAddress');
            const { serverFetch } = await import('@/sync/http/client');
            restored = await restoreServerAccountForTest({
                serverUrl: endpoint, serverIdentityId: identity, credentials, additionalRequestOrigins: [alternate],
                request: async (url, init) => {
                    const { origin, pathname } = new URL(String(url));
                    const atAlternate = origin === alternate;
                    const reportedIdentity = atAlternate && decision === 'identity_mismatch' ? 'srv_wrong_address' : movedIdentity;
                    if (atAlternate && new Headers(init?.headers).has('Authorization')) signedRequestsAtAlternate.push(pathname);
                    if (pathname === '/v1/features' || pathname === '/v1/features/authenticated') {
                        return Response.json(createRootLayoutFeaturesResponse({
                            capabilities: { server: { canonicalServerUrl: atAlternate ? canonical : endpoint },
                                serverIdentity: { serverIdentityId: atAlternate ? reportedIdentity : identity } },
                            ...(pathname === '/v1/features/authenticated' ? { homeConnectionDescriptor: descriptor } : {}),
                        }));
                    }
                    if (pathname === '/v1/account/encryption/currentness') return Response.json(currentness);
                    if (pathname === '/v1/account/encryption') return Response.json({ mode: currentness.mode, updatedAt: currentness.updatedAt });
                    if (pathname === '/v2/retention-policy') return Response.json({ reached: origin });
                    return null;
                },
            });
            const inactiveHome = decision === 'inactive' ? await profiles.adoptHomeProfile({
                descriptor: { serverUrl: canonical, homeServerIdentityId: movedIdentity }, source: 'manual',
            }) : null;
            const screen = await renderScreen(React.createElement(AuthProvider, {
                initialCredentials: credentials, children: React.createElement(React.Fragment),
            }));
            try {
                const readEndpoint = async () => (await serverFetch('/v2/retention-policy', {}, { includeAuth: false, retry: 'none' })).json();
                expect(await readEndpoint()).toEqual({ reached: endpoint });
                const before = connection.getAppliedActiveServerSnapshot();
                let result: Awaited<ReturnType<typeof connectHomeAtAddress>> | undefined;
                await act(async () => {
                    result = await connectHomeAtAddress({
                        serverUrl: alternate, expectedServerIdentityId: movedIdentity,
                        confirmCanonicalUrl: async () => decision !== 'declined',
                        confirmInsecureHttp: async () => true,
                    });
                });
                if (decision === 'accepted' || decision === 'inactive') {
                    const profile = profiles.getServerProfileById(movedIdentity);
                    expect(result).toMatchObject({ kind: 'connected', profile: { id: (inactiveHome ?? restored.home).id } });
                    expect(profile && resolveHomeConnectionAddress(profile)).toBe(alternate);
                } else {
                    expect(result).toMatchObject({ kind: decision });
                    expect(signedRequestsAtAlternate).toEqual([]);
                    expect(profiles.getServerProfileById(identity)).toEqual(restored.home);
                }
                if (decision === 'accepted') {
                    await vi.waitFor(() => {
                        const applied = connection.getAppliedActiveServerSnapshot();
                        expect(applied).toMatchObject({ serverId: before.serverId, serverUrl: before.serverUrl });
                        expect(applied.generation).toBeGreaterThan(before.generation);
                    });
                } else {
                    expect(connection.getAppliedActiveServerSnapshot()).toEqual(before);
                }
                expect(await readEndpoint()).toEqual({ reached: decision === 'accepted' ? alternate : endpoint });
                expect(getCurrentAuth()).toMatchObject({ isAuthenticated: true, credentials });
            } finally { await screen.unmount(); }
        },
    );

    it('applies a focused Home descriptor published before or after mount while retaining legacy custody', async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = 'auth_context_descriptor_revision';
        profiles.resetServerProfilesRuntimeForTests({ preserveGenerations: true });
        const endpoint = 'https://descriptor-context.test';
        const homeServerIdentityId = 'srv_descriptor_context';
        const secondAddress = 'https://descriptor-context-second.test';
        const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'descriptor-account' })).toString('base64url')}.signature`,
            secret: Buffer.alloc(32, 8).toString('base64url') };
        const currentness = createAccountEncryptionCurrentnessFixtureForCredentials(credentials);
        restored = await restoreServerAccountForTest({
            serverUrl: endpoint, serverIdentityId: homeServerIdentityId, credentials, additionalRequestOrigins: [secondAddress],
            request: async (url) => {
                const { origin, pathname } = new URL(String(url));
                if (origin === secondAddress && pathname === '/v1/features') return Response.json(createRootLayoutFeaturesResponse());
                if (pathname === '/v1/account/encryption/currentness') return Response.json(currentness);
                if (pathname === '/v1/account/encryption') {
                    return Response.json({ mode: currentness.mode, updatedAt: currentness.updatedAt });
                }
                return null;
            },
        });
        const before = connection.getAppliedActiveServerSnapshot();
        const descriptor = { v: 1 as const, homeServerIdentityId, canonicalServerUrl: endpoint, revision: 1,
            endpoints: [{ kind: 'https' as const, url: endpoint }] };
        await profiles.adoptHomeProfile({ descriptor, source: 'qr', descriptorAuthority: 'current_connection_observation' });
        const startup = getActiveServerSnapshot();
        expect(startup.connectionDescriptorRevision).toBe(1);
        expect(startup.generation).toBeGreaterThan(before.generation);
        const screen = await renderScreen(React.createElement(AuthProvider, {
            initialCredentials: credentials, children: React.createElement(React.Fragment),
        }));
        try {
            await vi.waitFor(() => {
                expect(connection.getAppliedActiveServerSnapshot()).toMatchObject({
                    serverId: startup.serverId, generation: startup.generation,
                });
                expect(getActiveServerSnapshot().carrier).toBe('https');
            });
            // A newer revision with the same way to reach the Home leaves the applied Home, and any open work, alone.
            await act(async () => {
                expect(await profiles.reconcileServerProfileHomeConnectionDescriptor({ serverUrl: endpoint,
                    observedServerIdentityId: homeServerIdentityId, descriptor: { ...descriptor, revision: 2 },
                })).toMatchObject({ kind: 'applied' });
            });
            expect(getActiveServerSnapshot()).toMatchObject({ connectionDescriptorRevision: 2, generation: startup.generation, carrier: 'https' });
            await act(async () => {
                await profiles.reconcileServerProfileHomeConnectionDescriptor({ serverUrl: endpoint,
                    observedServerIdentityId: homeServerIdentityId, descriptor: { ...descriptor, revision: 3, endpoints: [{ kind: 'https', url: secondAddress }] },
                });
                // The move is made once the second address has answered as this Home.
                await vi.waitFor(() => expect(getActiveServerSnapshot().connectionDescriptorRevision).toBe(3));
            });
            const selected = getActiveServerSnapshot();
            expect(selected.connectionDescriptorRevision).toBe(3);
            expect(selected.generation).toBeGreaterThan(startup.generation);
            await vi.waitFor(() => expect(connection.getAppliedActiveServerSnapshot()).toMatchObject({
                serverId: selected.serverId, generation: selected.generation,
            }));
            expect(getCurrentAuth()?.credentials).toEqual(credentials);
            expect(getCurrentAuth()?.isAuthenticated).toBe(true);
        } finally { await screen.unmount(); }
    });
});
