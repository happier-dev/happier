import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import type { Socket } from 'socket.io-client';

import {
    createAccountTokenForTests,
    createHomeGovernanceHarness,
    installHomeGovernanceBoundaries,
    waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import {
    configureConnectedServerSocketBoundary,
    configureConnectedServerSocketBoundaryWithoutInitialCurrentness,
    installDisconnectedServerSocketBoundary,
} from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { encodeBase64 } from '@/encryption/base64';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { apiSocket } from '@/sync/api/session/apiSocket';
import { getActiveServerSnapshot, upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { createServerFetchAtEndpoint, createServerFetchForActiveServer } from '@/sync/http/client';
import { captureAccountEncryptionObservationForHome } from '@/sync/http/accountEncryptionObservationBinding';
import {
    fetchAccountEncryptionIdentity,
    fetchAccountEncryptionMode,
    invalidateAccountEncryptionModeCache,
} from './apiAccountEncryptionMode';
import { readAccountE2eeCustody, TokenStorage } from '@/auth/storage/tokenStorage';
import { admitHomeCredential } from '@/sync/runtime/orchestration/homeAccountChange';
import { createServerRequestForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { prepareCollectionOperation } from '@/sync/api/plugins/data/activePluginCollectionClient';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { setRuntimeFetch, resetRuntimeFetch } from '@/utils/system/runtimeFetch';
import { resetServerReachabilitySupervisors } from '@/sync/runtime/connectivity/serverReachabilitySupervisorPool';
import { serverScopedRpcSocketPool } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool';
import { createServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { setServerProfileIdentityForUrl } from '@/sync/domains/server/serverProfiles';
import { recordAccountStoredContentServerRequirements } from '@/sync/http/accountStoredContentCompatibility';
import { retireActiveServerAccountScopeLifetime, type ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
beforeAll(loadSyncSingletonForTests);

afterEach(async () => {
    retireActiveServerAccountScopeLifetime();
    apiSocket.disconnect();
    await serverScopedRpcSocketPool.stopAll();
    await resetServerReachabilitySupervisors();
    invalidateAccountEncryptionModeCache();
    await home.reset();
    resetRuntimeFetch();
    vi.restoreAllMocks();
});

it('preserves an admitted socket observation across equivalent server profile identifiers (0 extra currentness GETs)', async () => {
    const accountId = 'acct-alias-observation';
    const serverUrl = 'https://alias-observation.test';
    const portableId = 'srv_portable_alias_1';
    const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }) };
    const serverId = await home.addHome({
        name: 'Alias Home',
        serverUrl,
        accountId,
        credentials,
        accountEncryptionMode: 'plain',
        currentAccount: true,
    });
    setServerProfileIdentityForUrl(serverUrl, portableId);

    let currentnessGets = 0;
    setRuntimeFetch(async (url, init) => {
        if (new URL(String(url)).pathname === '/v1/account/encryption/currentness') {
            currentnessGets += 1;
            return Response.json(createPlainAccountEncryptionCurrentnessFixture());
        }
        return home.request(url, init);
    });

    let socket: Socket | undefined;
    installDisconnectedServerSocketBoundary(current => {
        socket = current;
        configureConnectedServerSocketBoundary(current);
    });
    apiSocket.initialize({
        endpoint: serverUrl,
        token: credentials.token,
        credentials,
        serverId,
        generation: getActiveServerSnapshot().generation,
        request: createServerFetchAtEndpoint({ endpointUrl: serverUrl, serverId, credentials }),
        isCurrent: () => true,
    }, null);
    await waitForHomeGovernance(() => expect(socket?.connected).toBe(true));
    await waitForHomeGovernance(() => expect(apiSocket.getAccountEncryptionObservationBinding(credentials)?.peek()).not.toBeNull());

    const before = currentnessGets;
    const observation = captureAccountEncryptionObservationForHome({
        serverId: portableId,
        endpointUrl: serverUrl,
        credentials,
    });
    expect(observation).toBeDefined();

    // Caller constructs an explicit endpoint fetch using the portable identity alias while the socket used profile id.
    const request = createServerFetchAtEndpoint({
        endpointUrl: serverUrl,
        serverId: portableId,
        credentials,
        accountEncryptionObservation: observation,
    });

    const identities = await Promise.all(
        Array.from({ length: 6 }, () => fetchAccountEncryptionIdentity(credentials, { request, usage: 'identity' })),
    );
    expect(identities.every(identity => identity.mode === 'plain')).toBe(true);
    expect(currentnessGets - before).toBe(0);
});

it('borrows the socket observation on requests created before socket connect and via createServerRequestForServerAccountScope (0 extra GETs)', async () => {
    const accountId = 'acct-late-connect-borrow';
    const serverUrl = 'https://late-connect-borrow.test';
    const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }) };
    const serverId = await home.addHome({
        name: 'Late Connect Home',
        serverUrl,
        accountId,
        credentials,
        accountEncryptionMode: 'plain',
        currentAccount: true,
    });

    let currentnessGets = 0;
    setRuntimeFetch(async (url, init) => {
        if (new URL(String(url)).pathname === '/v1/account/encryption/currentness') {
            currentnessGets += 1;
            return Response.json(createPlainAccountEncryptionCurrentnessFixture());
        }
        return home.request(url, init);
    });

    // Capture an active-server request BEFORE the socket connects.
    const activeRequestBeforeConnect = createServerFetchForActiveServer(getActiveServerSnapshot(), { credentials });
    const scopedRequest = createServerRequestForServerAccountScope({
        scope: createServerAccountScope(serverId, accountId)!,
        activeRequest: activeRequestBeforeConnect,
    });

    let socket: Socket | undefined;
    installDisconnectedServerSocketBoundary(current => {
        socket = current;
        configureConnectedServerSocketBoundary(current);
    });
    apiSocket.initialize({
        endpoint: serverUrl,
        token: credentials.token,
        credentials,
        serverId,
        generation: getActiveServerSnapshot().generation,
        request: createServerFetchAtEndpoint({ endpointUrl: serverUrl, serverId, credentials }),
        isCurrent: () => true,
    }, null);
    await waitForHomeGovernance(() => expect(socket?.connected).toBe(true));
    await waitForHomeGovernance(() => expect(apiSocket.getAccountEncryptionObservationBinding(credentials)?.peek()).not.toBeNull());

    const before = currentnessGets;
    const results = await Promise.all([
        fetchAccountEncryptionIdentity(credentials, { request: activeRequestBeforeConnect, usage: 'identity' }),
        fetchAccountEncryptionIdentity(credentials, { request: activeRequestBeforeConnect, usage: 'identity' }),
        fetchAccountEncryptionIdentity(credentials, { request: scopedRequest, usage: 'identity' }),
        fetchAccountEncryptionIdentity(credentials, { request: scopedRequest, usage: 'identity' }),
    ]);
    expect(results.every(identity => identity.mode === 'plain')).toBe(true);
    expect(currentnessGets - before).toBe(0);
});

it('coalesces 4 concurrent plugin collection preparations onto 1 single-flight encryption/currentness GET when socket observation is absent', async () => {
    const accountId = 'acct-plugin-singleflight';
    const serverUrl = 'https://plugin-singleflight.test';
    const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }) };
    const serverId = await home.addHome({
        name: 'Plugin SingleFlight Home',
        serverUrl,
        accountId,
        credentials,
        accountEncryptionMode: 'plain',
        currentAccount: true,
    });
    recordAccountStoredContentServerRequirements({
        serverUrl,
        requirements: {
            v: 1,
            minimumProtocolVersion: 2,
            currentProtocolVersion: 3,
            declarationTransport: 'http-header-and-socket-auth-v1',
        },
    });
    const lifetime: ActiveServerAccountScopeLifetime = {
        scope: createServerAccountScope(serverId, accountId)!,
        isCurrent: () => true,
        onRetire: () => ({ dispose: () => {} }),
    };

    let currentnessGets = 0;
    const gate = createDeferred<void>();
    setRuntimeFetch(async (url, init) => {
        if (new URL(String(url)).pathname === '/v1/account/encryption/currentness') {
            currentnessGets += 1;
            await gate.promise;
            return Response.json(createPlainAccountEncryptionCurrentnessFixture());
        }
        return home.request(url, init);
    });

    // Socket is intentionally not connected (cold open / reconnect window): 4 concurrent plugin queries open together.
    const pending = Promise.all([
        prepareCollectionOperation(undefined, lifetime),
        prepareCollectionOperation(undefined, lifetime),
        prepareCollectionOperation(undefined, lifetime),
        prepareCollectionOperation(undefined, lifetime),
    ]);

    await waitForHomeGovernance(() => expect(currentnessGets).toBeGreaterThanOrEqual(1));
    gate.resolve();
    const outcomes = await pending;
    try {
        expect(outcomes.every(outcome => outcome.status === 'ready')).toBe(true);
        // Must coalesce onto 1 single-flight HTTP read via authority.readTransport, never 4.
        expect(currentnessGets).toBe(1);
    } finally {
        for (const outcome of outcomes) {
            if (outcome.status === 'ready') await outcome.operation.release();
        }
    }
});

it('adopts the live same-Account socket successor when transport-withdrawal retires an in-flight shared mode read (FO-2b v4)', async () => {
    const accountId = 'acct-fo2b-succ-same';
    const serverUrl = 'https://fo2b-succ-same.test';
    const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }) };
    const serverId = await home.addHome({
        name: 'FO-2b Successor Same Home',
        serverUrl,
        accountId,
        credentials,
        accountEncryptionMode: 'plain',
        currentAccount: true,
    });

    const modeGate = createDeferred<void>();
    const modeIssued = createDeferred<void>();
    let currentnessGets = 0;
    setRuntimeFetch(async (url, init) => {
        const pathname = new URL(String(url)).pathname;
        if (pathname === '/v1/account/encryption') {
            modeIssued.resolve();
            await modeGate.promise;
            return Response.json({ mode: 'e2ee', updatedAt: 1 });
        }
        if (pathname === '/v1/account/encryption/currentness') {
            currentnessGets += 1;
            return Response.json({ ...createPlainAccountEncryptionCurrentnessFixture(), mode: 'plain', updatedAt: 77 });
        }
        return home.request(url, init);
    });

    // Socket is disconnected while focused readiness read starts on /v1/account/encryption.
    const pendingMode = fetchAccountEncryptionMode(credentials);
    void pendingMode.catch(() => {});
    try {
        await modeIssued.promise;

        // A Sync socket connects for this same Home and same Account and receives its live witness.
        let socket: Socket | undefined;
        installDisconnectedServerSocketBoundary(current => {
            socket = current;
            configureConnectedServerSocketBoundary(current);
        });
        apiSocket.initialize({
            endpoint: serverUrl,
            token: credentials.token,
            credentials,
            serverId,
            generation: getActiveServerSnapshot().generation,
            request: createServerFetchAtEndpoint({ endpointUrl: serverUrl, serverId, credentials }),
            isCurrent: () => true,
        }, null);
        await waitForHomeGovernance(() => expect(socket?.connected).toBe(true));
        await waitForHomeGovernance(() => expect(apiSocket.getAccountEncryptionObservationBinding(credentials)?.peek()?.mode).toBe('plain'));

        // Release the stale pre-connect HTTP response: shared readiness MUST retire it and adopt
        // the live same-Account successor witness instead of failing or returning stale 'e2ee'.
        modeGate.resolve();
        await expect(pendingMode).resolves.toMatchObject({ mode: 'plain' });
        expect(currentnessGets).toBe(0);
    } finally {
        modeGate.resolve();
    }
});

it('refuses successor adoption and fails closed on foreign Account, Home switch, real invalidation, and mid-adoption scope-reset (FO-2b v4)', async () => {
    const serverUrl = 'https://fo2b-succ-failclosed.test';
    const accountAId = 'acct-fo2b-failclosed-a';
    const accountBId = 'acct-fo2b-failclosed-b';
    const credentialsA = { token: createAccountTokenForTests(accountAId, { currentAccount: true }) };
    const credentialsB = { token: createAccountTokenForTests(accountBId, { currentAccount: true }) };
    const serverId = await home.addHome({
        name: 'FO-2b Fail-Closed Home',
        serverUrl,
        accountId: accountAId,
        credentials: credentialsA,
        accountEncryptionMode: 'plain',
        currentAccount: true,
    });

    // Case 1: Foreign Account socket connects on the same Home while Account A's read is in flight -> NEVER leak Account B's mode.
    {
        const modeGate = createDeferred<void>();
        const modeIssued = createDeferred<void>();
        setRuntimeFetch(async (url, init) => {
            const pathname = new URL(String(url)).pathname;
            if (pathname === '/v1/account/encryption') {
                modeIssued.resolve();
                await modeGate.promise;
                return Response.json({ mode: 'e2ee', updatedAt: 1 });
            }
            if (pathname === '/v1/account/encryption/currentness') {
                return Response.json({ ...createPlainAccountEncryptionCurrentnessFixture(), mode: 'plain', updatedAt: 88 });
            }
            return home.request(url, init);
        });
        const pendingA = fetchAccountEncryptionMode(credentialsA);
        void pendingA.catch(() => {});
        try {
            await modeIssued.promise;

            await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId }, credentialsB);
            admitHomeCredential(serverId, credentialsB);
            let socket: Socket | undefined;
            installDisconnectedServerSocketBoundary(current => {
                socket = current;
                configureConnectedServerSocketBoundaryWithoutInitialCurrentness(current);
            });
            apiSocket.initialize({
                endpoint: serverUrl,
                token: credentialsB.token,
                credentials: credentialsB,
                serverId,
                generation: getActiveServerSnapshot().generation,
                request: createServerFetchAtEndpoint({ endpointUrl: serverUrl, serverId, credentials: credentialsB }),
                isCurrent: () => true,
            }, null);
            await waitForHomeGovernance(() => expect(socket?.connected).toBe(true));
            const foreignBinding = apiSocket.getAccountEncryptionObservationBinding(credentialsB);
            expect(foreignBinding).not.toBeNull();
            await expect(foreignBinding!.read()).resolves.toMatchObject({ mode: 'plain', updatedAt: 88 });

            modeGate.resolve();
            await expect(pendingA).rejects.toMatchObject({ code: 'account-encryption-mode-read-retired', canTryAgain: false });
        } finally {
            modeGate.resolve();
            apiSocket.disconnect();
            await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId }, credentialsA);
            admitHomeCredential(serverId, credentialsA);
        }
    }

    // Case 2: Real invalidation (not transport-withdrawal) retires adoption even when same-Account socket is connected.
    {
        const modeGate = createDeferred<void>();
        const modeIssued = createDeferred<void>();
        setRuntimeFetch(async (url, init) => {
            if (new URL(String(url)).pathname === '/v1/account/encryption') {
                modeIssued.resolve();
                await modeGate.promise;
                return Response.json({ mode: 'e2ee', updatedAt: 1 });
            }
            return home.request(url, init);
        });
        const pendingA = fetchAccountEncryptionMode(credentialsA);
        void pendingA.catch(() => {});
        try {
            await modeIssued.promise;

            let socket: Socket | undefined;
            installDisconnectedServerSocketBoundary(current => {
                socket = current;
                configureConnectedServerSocketBoundary(current);
            });
            apiSocket.initialize({
                endpoint: serverUrl,
                token: credentialsA.token,
                credentials: credentialsA,
                serverId,
                generation: getActiveServerSnapshot().generation,
                request: createServerFetchAtEndpoint({ endpointUrl: serverUrl, serverId, credentials: credentialsA }),
                isCurrent: () => true,
            }, null);
            await waitForHomeGovernance(() => expect(socket?.connected).toBe(true));
            await waitForHomeGovernance(() => expect(apiSocket.getAccountEncryptionObservationBinding(credentialsA)?.peek()?.mode).toBe('plain'));

            invalidateAccountEncryptionModeCache({ serverId });
            modeGate.resolve();
            await expect(pendingA).rejects.toMatchObject({ code: 'account-encryption-mode-read-retired', canTryAgain: false });
        } finally {
            modeGate.resolve();
            apiSocket.disconnect();
        }
    }

    // Case 3: Mid-adoption scope-reset while awaiting successor.read() fails closed instead of returning the resolved witness.
    {
        const modeGate = createDeferred<void>();
        const modeIssued = createDeferred<void>();
        const currentnessGate = createDeferred<void>();
        const currentnessIssued = createDeferred<void>();
        setRuntimeFetch(async (url, init) => {
            const pathname = new URL(String(url)).pathname;
            if (pathname === '/v1/account/encryption') {
                modeIssued.resolve();
                await modeGate.promise;
                return Response.json({ mode: 'e2ee', updatedAt: 1 });
            }
            if (pathname === '/v1/account/encryption/currentness') {
                currentnessIssued.resolve();
                await currentnessGate.promise;
                return Response.json({ ...createPlainAccountEncryptionCurrentnessFixture(), mode: 'plain', updatedAt: 99 });
            }
            return home.request(url, init);
        });
        const pendingA = fetchAccountEncryptionMode(credentialsA);
        void pendingA.catch(() => {});
        try {
            await modeIssued.promise;

            let socket: Socket | undefined;
            installDisconnectedServerSocketBoundary(current => {
                socket = current;
                configureConnectedServerSocketBoundaryWithoutInitialCurrentness(current);
            });
            apiSocket.initialize({
                endpoint: serverUrl,
                token: credentialsA.token,
                credentials: credentialsA,
                serverId,
                generation: getActiveServerSnapshot().generation,
                request: createServerFetchAtEndpoint({ endpointUrl: serverUrl, serverId, credentials: credentialsA }),
                isCurrent: () => true,
            }, null);
            await waitForHomeGovernance(() => expect(socket?.connected).toBe(true));

            const outcome = Promise.race([
                currentnessIssued.promise.then(() => 'adopted' as const),
                pendingA.then(() => 'resolved' as const, () => 'retired' as const),
            ]);
            modeGate.resolve();
            expect(await outcome).toBe('adopted');
            // scope-reset invalidates currentness without aborting observation.read(), proving the post-await guard fails closed.
            invalidateAccountEncryptionModeCache({ serverId, reason: 'scope-reset' });
            currentnessGate.resolve();
            await expect(pendingA).rejects.toMatchObject({ code: 'account-encryption-mode-read-retired', canTryAgain: false });
        } finally {
            modeGate.resolve();
            currentnessGate.resolve();
            apiSocket.disconnect();
        }
    }

    // Case 4: Focused Home switch while in flight refuses adoption.
    {
        const modeGate = createDeferred<void>();
        const modeIssued = createDeferred<void>();
        setRuntimeFetch(async (url, init) => {
            if (new URL(String(url)).pathname === '/v1/account/encryption') {
                modeIssued.resolve();
                await modeGate.promise;
                return Response.json({ mode: 'e2ee', updatedAt: 1 });
            }
            return home.request(url, init);
        });
        const pendingA = fetchAccountEncryptionMode(credentialsA);
        void pendingA.catch(() => {});
        try {
            await modeIssued.promise;

            await upsertAndActivateServer({ serverUrl: 'https://fo2b-switched-home.test', scope: 'tab' });
            modeGate.resolve();
            await expect(pendingA).rejects.toMatchObject({ code: 'account-encryption-mode-read-retired', canTryAgain: false });
        } finally {
            modeGate.resolve();
        }
    }
});

it('adopts a pushed e2ee update and never returns plain when encryption turns on while old and new socket HTTP reads are held (FO-2b v4 security)', async () => {
    const accountId = 'acct-fo2b-sec-e2ee-on';
    const serverUrl = 'https://fo2b-sec-e2ee-on.test';
    const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }) };
    const serverId = await home.addHome({
        name: 'FO-2b Security E2EE On Home',
        serverUrl,
        accountId,
        credentials,
        accountEncryptionMode: 'plain',
        currentAccount: true,
    });

    // Subcase A1: BOTH the old /v1/account/encryption HTTP read and the new socket's
    // /v1/account/encryption/currentness HTTP read are held answering 'plain'. Push 'e2ee'
    // through the real socket 'update', then release both -> MUST resolve 'e2ee', NEVER 'plain'.
    {
        const modeGate = createDeferred<void>();
        const modeIssued = createDeferred<void>();
        const currentnessGate = createDeferred<void>();
        const currentnessIssued = createDeferred<void>();
        setRuntimeFetch(async (url, init) => {
            const pathname = new URL(String(url)).pathname;
            if (pathname === '/v1/account/encryption') {
                modeIssued.resolve();
                await modeGate.promise;
                return Response.json({ mode: 'plain', updatedAt: 1 });
            }
            if (pathname === '/v1/account/encryption/currentness') {
                currentnessIssued.resolve();
                await currentnessGate.promise;
                return Response.json({ ...createPlainAccountEncryptionCurrentnessFixture(), mode: 'plain', version: 1, updatedAt: 10 });
            }
            return home.request(url, init);
        });

        const pendingMode = fetchAccountEncryptionMode(credentials);
        void pendingMode.catch(() => {});
        let socketRead: Promise<unknown> | undefined;
        try {
            await modeIssued.promise;

            let socket: Socket | undefined;
            installDisconnectedServerSocketBoundary(current => {
                socket = current;
                configureConnectedServerSocketBoundaryWithoutInitialCurrentness(current);
            });
            apiSocket.initialize({
                endpoint: serverUrl,
                token: credentials.token,
                credentials,
                serverId,
                generation: getActiveServerSnapshot().generation,
                request: createServerFetchAtEndpoint({ endpointUrl: serverUrl, serverId, credentials }),
                isCurrent: () => true,
            }, null);
            await waitForHomeGovernance(() => expect(socket?.connected).toBe(true));

            const binding = apiSocket.getAccountEncryptionObservationBinding(credentials);
            expect(binding).not.toBeNull();
            socketRead = binding!.read();
            void socketRead.catch(() => {});
            await currentnessIssued.promise;

            const e2eeCurrentness = {
                ...createPlainAccountEncryptionCurrentnessFixture(),
                mode: 'e2ee' as const,
                version: 2,
                updatedAt: 20,
                contentKeyFingerprint: 'fp-e2ee-turned-on-a1',
            };
            const update = {
                id: 'fo2b-sec-e2ee-on-a1',
                seq: 2,
                createdAt: 2,
                body: { t: 'update-account', id: accountId, encryptionCurrentness: e2eeCurrentness },
            };
            for (const listener of socket!.listenersAny()) listener('update', update);

            modeGate.resolve();
            currentnessGate.resolve();
            await expect(pendingMode).resolves.toMatchObject({ mode: 'e2ee', updatedAt: 20 });
            await expect(socketRead).resolves.toMatchObject({ mode: 'e2ee', updatedAt: 20 });
        } finally {
            modeGate.resolve();
            currentnessGate.resolve();
            apiSocket.disconnect();
            if (socketRead) await Promise.allSettled([socketRead]);
        }
    }

    // Subcase A2: Old HTTP read retires and enters successor.read(), which holds on the new
    // socket's 'plain' HTTP currentness read; 'e2ee' is pushed through the real socket 'update'
    // before release -> MUST resolve 'e2ee', NEVER 'plain'.
    {
        const modeGate = createDeferred<void>();
        const modeIssued = createDeferred<void>();
        const currentnessGate = createDeferred<void>();
        const currentnessIssued = createDeferred<void>();
        setRuntimeFetch(async (url, init) => {
            const pathname = new URL(String(url)).pathname;
            if (pathname === '/v1/account/encryption') {
                modeIssued.resolve();
                await modeGate.promise;
                return Response.json({ mode: 'plain', updatedAt: 1 });
            }
            if (pathname === '/v1/account/encryption/currentness') {
                currentnessIssued.resolve();
                await currentnessGate.promise;
                return Response.json({ ...createPlainAccountEncryptionCurrentnessFixture(), mode: 'plain', version: 1, updatedAt: 11 });
            }
            return home.request(url, init);
        });

        const pendingMode = fetchAccountEncryptionMode(credentials);
        void pendingMode.catch(() => {});
        try {
            await modeIssued.promise;

            let socket: Socket | undefined;
            installDisconnectedServerSocketBoundary(current => {
                socket = current;
                configureConnectedServerSocketBoundaryWithoutInitialCurrentness(current);
            });
            apiSocket.initialize({
                endpoint: serverUrl,
                token: credentials.token,
                credentials,
                serverId,
                generation: getActiveServerSnapshot().generation,
                request: createServerFetchAtEndpoint({ endpointUrl: serverUrl, serverId, credentials }),
                isCurrent: () => true,
            }, null);
            await waitForHomeGovernance(() => expect(socket?.connected).toBe(true));

            const adopted = Promise.race([
                currentnessIssued.promise.then(() => 'adopted' as const),
                pendingMode.then(() => 'resolved' as const, () => 'retired' as const),
            ]);
            modeGate.resolve();
            expect(await adopted).toBe('adopted');

            const e2eeCurrentness = {
                ...createPlainAccountEncryptionCurrentnessFixture(),
                mode: 'e2ee' as const,
                version: 3,
                updatedAt: 30,
                contentKeyFingerprint: 'fp-e2ee-turned-on-a2',
            };
            const update = {
                id: 'fo2b-sec-e2ee-on-a2',
                seq: 3,
                createdAt: 3,
                body: { t: 'update-account', id: accountId, encryptionCurrentness: e2eeCurrentness },
            };
            for (const listener of socket!.listenersAny()) listener('update', update);

            currentnessGate.resolve();
            await expect(pendingMode).resolves.toMatchObject({ mode: 'e2ee', updatedAt: 30 });
        } finally {
            modeGate.resolve();
            currentnessGate.resolve();
            apiSocket.disconnect();
        }
    }
});

it('refuses successor adoption with account_mode_downgrade_unverified when credentials hold active E2EE keys and the socket reports plain (FO-2b v4 security)', async () => {
    const accountId = 'acct-fo2b-sec-active-downgrade';
    const serverUrl = 'https://fo2b-sec-active-downgrade.test';
    const credentials = {
        token: createAccountTokenForTests(accountId, { currentAccount: true }),
        secret: encodeBase64(new Uint8Array(32).fill(29), 'base64url'),
    };
    expect(readAccountE2eeCustody(credentials)).toBe('active');
    const serverId = await home.addHome({
        name: 'FO-2b Active Custody Downgrade Home',
        serverUrl,
        accountId,
        credentials,
        accountEncryptionMode: 'e2ee',
        currentAccount: true,
    });

    // Subcase B1: Socket reports 'plain' through a real socket 'update' while credentials hold active keys.
    {
        const modeGate = createDeferred<void>();
        const modeIssued = createDeferred<void>();
        let currentnessGets = 0;
        setRuntimeFetch(async (url, init) => {
            const pathname = new URL(String(url)).pathname;
            if (pathname === '/v1/account/encryption') {
                modeIssued.resolve();
                await modeGate.promise;
                return Response.json({ mode: 'e2ee', updatedAt: 1 });
            }
            if (pathname === '/v1/account/encryption/currentness') {
                currentnessGets += 1;
                return Response.json({ ...createPlainAccountEncryptionCurrentnessFixture(), mode: 'plain', version: 2, updatedAt: 20 });
            }
            return home.request(url, init);
        });

        const pendingMode = fetchAccountEncryptionMode(credentials);
        void pendingMode.catch(() => {});
        try {
            await modeIssued.promise;

            let socket: Socket | undefined;
            installDisconnectedServerSocketBoundary(current => {
                socket = current;
                configureConnectedServerSocketBoundaryWithoutInitialCurrentness(current);
            });
            apiSocket.initialize({
                endpoint: serverUrl,
                token: credentials.token,
                credentials,
                serverId,
                generation: getActiveServerSnapshot().generation,
                request: createServerFetchAtEndpoint({ endpointUrl: serverUrl, serverId, credentials }),
                isCurrent: () => true,
            }, null);
            await waitForHomeGovernance(() => expect(socket?.connected).toBe(true));

            const downgradeUpdate = {
                id: 'fo2b-sec-downgrade-b1',
                seq: 2,
                createdAt: 2,
                body: {
                    t: 'update-account',
                    id: accountId,
                    encryptionCurrentness: createPlainAccountEncryptionCurrentnessFixture({ version: 2, updatedAt: 20 }),
                },
            };
            for (const listener of socket!.listenersAny()) listener('update', downgradeUpdate);

            modeGate.resolve();
            await expect(pendingMode).rejects.toMatchObject({
                code: 'account_mode_downgrade_unverified',
                canTryAgain: false,
            });
            // The one fresh read that could carry the person's own statement.
            expect(currentnessGets).toBe(1);
        } finally {
            modeGate.resolve();
            apiSocket.disconnect();
        }
    }

    // Subcase B2: Socket has no initial snapshot and its demanded /v1/account/encryption/currentness
    // HTTP read reports 'plain' while credentials hold active keys -> MUST reject account_mode_downgrade_unverified.
    {
        const modeGate = createDeferred<void>();
        const modeIssued = createDeferred<void>();
        setRuntimeFetch(async (url, init) => {
            const pathname = new URL(String(url)).pathname;
            if (pathname === '/v1/account/encryption') {
                modeIssued.resolve();
                await modeGate.promise;
                return Response.json({ mode: 'e2ee', updatedAt: 1 });
            }
            if (pathname === '/v1/account/encryption/currentness') {
                return Response.json(createPlainAccountEncryptionCurrentnessFixture({ version: 3, updatedAt: 30 }));
            }
            return home.request(url, init);
        });

        const pendingMode = fetchAccountEncryptionMode(credentials);
        void pendingMode.catch(() => {});
        try {
            await modeIssued.promise;

            let socket: Socket | undefined;
            installDisconnectedServerSocketBoundary(current => {
                socket = current;
                configureConnectedServerSocketBoundaryWithoutInitialCurrentness(current);
            });
            apiSocket.initialize({
                endpoint: serverUrl,
                token: credentials.token,
                credentials,
                serverId,
                generation: getActiveServerSnapshot().generation,
                request: createServerFetchAtEndpoint({ endpointUrl: serverUrl, serverId, credentials }),
                isCurrent: () => true,
            }, null);
            await waitForHomeGovernance(() => expect(socket?.connected).toBe(true));

            modeGate.resolve();
            await expect(pendingMode).rejects.toMatchObject({
                code: 'account_mode_downgrade_unverified',
                canTryAgain: false,
            });
        } finally {
            modeGate.resolve();
            apiSocket.disconnect();
        }
    }
});
