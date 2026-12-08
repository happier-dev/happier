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
    installDisconnectedServerSocketBoundary,
} from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { apiSocket } from '@/sync/api/session/apiSocket';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { createServerFetchAtEndpoint, createServerFetchForActiveServer } from '@/sync/http/client';
import { captureAccountEncryptionObservationForHome } from '@/sync/http/accountEncryptionObservationBinding';
import { fetchAccountEncryptionIdentity, invalidateAccountEncryptionModeCache } from './apiAccountEncryptionMode';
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
