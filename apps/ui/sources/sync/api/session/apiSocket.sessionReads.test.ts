import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installLocalStorageMock, installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createPlainSessionCurrentProjectionRecordFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { ACCOUNT_TOKEN_FOR_TESTS_EXPIRES_AT_SECONDS, createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createDeferred } from '@/dev/testkit';
import { storage as syncStorage } from '@/sync/domains/state/storage';
import { fetchAndApplyMachines } from '@/sync/engine/machines/syncMachines';
import { getActiveServerSnapshot, upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { setRuntimeFetch, resetRuntimeFetch } from '@/utils/system/runtimeFetch';
import { readSessionByIdHttp, resetSessionByIdHttpReadsForTests } from '@/sync/engine/sessions/sessionByIdHttp';
import { SessionReadBatchRequestV1Schema } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import { StaleServerGenerationError } from '@/sync/http/client';
import { captureActiveServerRuntimeTarget, publishActiveServerRuntimeOrigin } from '@/sync/domains/server/serverProfiles';
import { MACHINE_ACCESS_CLASS_HTTP_HEADER_V1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { expireServerFeaturesSnapshotForReconnect, getServerFeaturesSnapshot, primeServerFeaturesSnapshot, resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { UsageAnalyticsQueryBatchRequestSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { queryUsageAnalyticsBatch } from '@/sync/api/account/apiUsageBatch';
import { apiSocket } from './apiSocket';

installTokenStorageWebPlatformMocks();
const socketBoundary = vi.hoisted(() => ({ autoConnect: true, connect: undefined as (() => void) | undefined }));
vi.mock('socket.io-client', async () => {
    const { createSocketIoBoundaryStub } = await import('@/dev/testkit/mocks/socketIo');
    return { io: () => {
        const boundary = createSocketIoBoundaryStub({ autoConnect: socketBoundary.autoConnect });
        socketBoundary.connect = () => boundary.trigger('connect');
        return boundary.socket;
    } };
});

const accountId = 'session-account';
const signIn = { currentAccount: true, signInId: 'session-read-sign-in' } as const;
const oldToken = createAccountTokenForTests(accountId, signIn);
const newToken = createAccountTokenForTests(accountId, {
    ...signIn,
    expiresAtSeconds: ACCOUNT_TOKEN_FOR_TESTS_EXPIRES_AT_SECONDS + 60,
});
const endpoint = 'https://session-recovery.example.test';
let storage: ReturnType<typeof installLocalStorageMock>;
let locks: ReturnType<typeof installWebLockManagerMock>;

beforeEach(async () => {
    storage = installLocalStorageMock();
    locks = installWebLockManagerMock();
    setRuntimeFetch(async () => Response.json({}));
    await upsertAndActivateServer({ serverUrl: endpoint, name: 'Session recovery' });
    await TokenStorage.setCredentials({ token: oldToken });
});
afterEach(async () => {
    socketBoundary.autoConnect = true;
    socketBoundary.connect = undefined;
    apiSocket.disconnect();
    const { resetServerReachabilitySupervisors } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
    await resetServerReachabilitySupervisors();
    const { stopAllEndpointSupervisorsForTests } = await import('@/sync/runtime/connectivity/endpointSupervisorPool');
    await stopAllEndpointSupervisorsForTests();
    resetSessionByIdHttpReadsForTests();
    resetRuntimeFetch();
    locks.restore();
    storage.restore();
    vi.restoreAllMocks();
});

function prepare(token = oldToken) {
    const snapshot = getActiveServerSnapshot();
    const target = { endpoint, serverId: snapshot.serverId, generation: snapshot.generation };
    apiSocket.initialize({ ...target, token, credentials: { token } }, null);
    const request = apiSocket.createRequestForPreparedTarget(target);
    const readTransport = apiSocket.createReadTransportForPreparedTarget(target);
    if (!readTransport) throw new Error('Expected an installed prepared read transport');
    return { target, request, readTransport };
}

it('shares the Home socket witness for prepared readers captured before connect and retained across a pause', async () => {
    const { readAccountEncryptionObservationBinding } = await import('@/sync/http/accountEncryptionObservationBinding');
    const { fetchAccountEncryptionIdentity, fetchBorrowedAccountEncryptionCurrentness,
        invalidateAccountEncryptionModeCache } = await import('@/sync/api/account/apiAccountEncryptionMode');
    let reads = 0;
    setRuntimeFetch(async input => {
        if (new URL(String(input)).pathname !== '/v1/account/encryption/currentness') return Response.json({});
        return Response.json(createPlainAccountEncryptionCurrentnessFixture({ updatedAt: ++reads }));
    });
    const credentials = { token: oldToken };
    socketBoundary.autoConnect = false;
    const { target, request } = prepare();
    const projections = [request, apiSocket.createRequestForPreparedTarget(target)];
    const connect = await vi.waitFor(() => {
        if (!socketBoundary.connect) throw new Error('Waiting for the Account socket');
        return socketBoundary.connect;
    });
    connect();
    const readBoth = () => Promise.all([
        fetchAccountEncryptionIdentity(credentials, { request: projections[0], usage: 'identity' }),
        fetchBorrowedAccountEncryptionCurrentness(credentials, { request: projections[1] }),
    ]);
    expect((await readBoth()).map(fact => fact.updatedAt)).toEqual([1, 1]);
    expect(reads).toBe(1);
    invalidateAccountEncryptionModeCache({ serverId: target.serverId });
    expect((await readBoth()).map(fact => fact.updatedAt)).toEqual([2, 2]);
    expect(reads).toBe(2);

    const previous = readAccountEncryptionObservationBinding(request, credentials);
    if (!previous) throw new Error('The prepared request should borrow the connected Home witness');
    apiSocket.disconnect({ visibilityPause: true });
    socketBoundary.connect = undefined;
    apiSocket.connect();
    const reconnect = await vi.waitFor(() => {
        if (!socketBoundary.connect) throw new Error('Waiting for the replacement Account socket');
        return socketBoundary.connect;
    });
    reconnect();
    const replacement = await vi.waitFor(() => {
        const binding = apiSocket.getAccountEncryptionObservationBinding(credentials);
        if (!binding) throw new Error('Waiting for the replacement Home witness');
        return binding;
    });
    const witness = await replacement.read();
    const settledReads = reads;

    expect(previous.isCurrent()).toBe(false);
    expect((await readBoth()).map(fact => fact.updatedAt)).toEqual([witness.updatedAt, witness.updatedAt]);
    expect(reads).toBe(settledReads);
});

it('opens Account Settings with the admitted boot witness while the prepared socket is connecting', async () => {
    const { resolveScopedAccountEncryption } = await import('@/sync/encryption/scopedAccountEncryption');
    const { readAccountSettingsOpeningMaterial } = await import('@/sync/engine/settings/accountSettingsWriteMaterial');
    const { invalidateAccountEncryptionModeCache } = await import('@/sync/api/account/apiAccountEncryptionMode');
    const credentials = { token: oldToken, secret: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=', custody: 'historical' as const };
    await TokenStorage.setCredentials(credentials);
    const snapshot = getActiveServerSnapshot();
    const target = { endpoint, serverId: snapshot.serverId, generation: snapshot.generation };
    let currentnessRequests = 0;
    setRuntimeFetch(async input => {
        if (new URL(String(input)).pathname !== '/v1/account/encryption/currentness') return Response.json({});
        currentnessRequests += 1;
        return Response.json(createPlainAccountEncryptionCurrentnessFixture({ updatedAt: currentnessRequests, settingsVersion: 7 }));
    });
    socketBoundary.autoConnect = false;

    try {
        const encryption = await resolveScopedAccountEncryption({
            serverId: target.serverId, serverUrl: endpoint, credentials, seedSocketBootWitness: true,
        });
        expect(encryption).toBeNull();
        expect(currentnessRequests).toBe(1);

        apiSocket.initialize({ ...target, token: oldToken, credentials }, encryption);
        const request = apiSocket.createRequestForPreparedTarget(target);
        const readTransport = apiSocket.createReadTransportForPreparedTarget(target);
        if (!readTransport) throw new Error('Expected the prepared Account read transport');
        const connect = await vi.waitFor(() => {
            if (!socketBoundary.connect) throw new Error('Waiting for the unconnected Account socket');
            return socketBoundary.connect;
        });

        const readOpeningMaterial = () => readAccountSettingsOpeningMaterial({ credentials, encryption, request, readTransport }, {
            serverId: target.serverId, accountId,
        });
        const opening = await readOpeningMaterial();
        expect(opening).toMatchObject({ identity: { mode: 'plain', updatedAt: 1 }, settingsVersion: 7 });
        expect(currentnessRequests, 'Settings opening must borrow the boot wire reply').toBe(1);

        connect();
        invalidateAccountEncryptionModeCache({ serverId: target.serverId });
        expect((await readOpeningMaterial()).identity.updatedAt).toBe(2);
        expect(currentnessRequests).toBe(2);
    } finally {
        invalidateAccountEncryptionModeCache({ serverId: target.serverId });
    }
});

it.each(['account', 'home', 'sign-in'] as const)('does not lend the boot currentness across a changed %s', async change => {
    const { fetchBorrowedAccountEncryptionCurrentness, invalidateAccountEncryptionModeCache } = await import('@/sync/api/account/apiAccountEncryptionMode');
    const { resolveScopedAccountEncryption } = await import('@/sync/encryption/scopedAccountEncryption');
    const original = { token: oldToken, secret: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=', custody: 'historical' as const };
    await TokenStorage.setCredentials(original);
    const { getServerProfileById, removeServerProfile, setServerProfileIdentityForUrl } = await import('@/sync/domains/server/serverProfiles');
    if (change === 'home') {
        expect(await setServerProfileIdentityForUrl(endpoint, 'srv_currentness_boot_original')).not.toBeNull();
    }
    socketBoundary.autoConnect = false;
    const reads: Array<{ endpoint: string; token: string | null }> = [];
    setRuntimeFetch(async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname !== '/v1/account/encryption/currentness') return Response.json({});
        reads.push({ endpoint: url.origin, token: new Headers(init?.headers).get('authorization') });
        return Response.json(createPlainAccountEncryptionCurrentnessFixture({ updatedAt: reads.length }));
    });
    const { serverId } = getActiveServerSnapshot();
    const boot = await resolveScopedAccountEncryption({ serverId, serverUrl: endpoint, credentials: original, seedSocketBootWitness: true });
    const originalSnapshot = getActiveServerSnapshot();
    const originalTarget = { endpoint, serverId: originalSnapshot.serverId, generation: originalSnapshot.generation };
    apiSocket.initialize({ ...originalTarget, token: oldToken, credentials: original }, boot);
    const first = {
        request: apiSocket.createRequestForPreparedTarget(originalTarget),
        readTransport: apiSocket.createReadTransportForPreparedTarget(originalTarget),
    };
    await vi.waitFor(() => expect(socketBoundary.connect).toBeTypeOf('function'));
    expect(boot).toBeNull();
    expect(reads).toEqual([{ endpoint, token: `Bearer ${oldToken}` }]);

    const otherToken = change === 'home' ? oldToken : createAccountTokenForTests(change === 'account' ? 'another-account' : accountId, {
        ...signIn, signInId: change === 'sign-in' ? 'another-sign-in' : signIn.signInId,
    });
    const credentials = { ...original, token: otherToken };
    if (change === 'home') {
        const originalHome = getServerProfileById(originalTarget.serverId);
        if (!originalHome) throw new Error('Expected the original Home profile');
        await removeServerProfile(originalHome.id);
        await upsertAndActivateServer({ serverUrl: endpoint, name: 'Replacement Home' });
        const nextHome = await setServerProfileIdentityForUrl(endpoint, 'srv_currentness_boot_replacement');
        expect(nextHome?.serverIdentityId).toBe('srv_currentness_boot_replacement');
    }
    await TokenStorage.setCredentials(credentials);
    const next = getActiveServerSnapshot();
    const target = { endpoint, serverId: next.serverId, generation: next.generation };
    apiSocket.initialize({ ...target, token: otherToken, credentials }, null);
    const request = apiSocket.createRequestForPreparedTarget(target);
    const readTransport = apiSocket.createReadTransportForPreparedTarget(target);
    if (!readTransport) throw new Error('Expected the replacement Account transport');
    try {
        await expect(fetchBorrowedAccountEncryptionCurrentness(credentials, { request, readTransport })).resolves.toMatchObject({ updatedAt: 2 });
        await expect(fetchBorrowedAccountEncryptionCurrentness(original, first)).rejects.toBeInstanceOf(StaleServerGenerationError);
        expect(reads).toEqual([{ endpoint, token: `Bearer ${oldToken}` }, { endpoint, token: `Bearer ${otherToken}` }]);
    } finally {
        invalidateAccountEncryptionModeCache();
    }
});

it('makes a separate wire read when the declared credential differs from the captured transport', async () => {
    const { fetchBorrowedAccountEncryptionCurrentness } = await import('@/sync/api/account/apiAccountEncryptionMode');
    const { createCapturedServerReadTransport } = await import('@/sync/runtime/orchestration/serverScopedRpc/capturedServerReadTransport');
    const { createServerFetchAtEndpoint } = await import('@/sync/http/client');
    const credentials = { token: oldToken };
    const otherCredentials = { token: createAccountTokenForTests('other-transport-account', signIn) };
    const release = createDeferred<void>();
    const started = createDeferred<void>();
    const wire: Array<string | null> = [];
    setRuntimeFetch(async (input, init) => {
        if (new URL(String(input)).pathname !== '/v1/account/encryption/currentness') return Response.json({});
        const bearer = new Headers(init?.headers).get('authorization');
        wire.push(bearer);
        if (wire.length === 1) {
            started.resolve();
            await release.promise;
            return Response.json(createPlainAccountEncryptionCurrentnessFixture({ updatedAt: 1 }));
        }
        return Response.json(createPlainAccountEncryptionCurrentnessFixture({ updatedAt: 2 }));
    });
    socketBoundary.autoConnect = false;
    const { target, request, readTransport } = prepare();
    const otherRequest = createServerFetchAtEndpoint({ endpointUrl: endpoint, serverId: target.serverId, credentials: otherCredentials });
    const otherTransport = createCapturedServerReadTransport({
        serverId: target.serverId,
        credentials: otherCredentials,
        prepared: { endpointUrl: endpoint, generation: target.generation, request: otherRequest },
    });

    const first = fetchBorrowedAccountEncryptionCurrentness(credentials, { request, readTransport });
    let second: ReturnType<typeof fetchBorrowedAccountEncryptionCurrentness> | undefined;
    try {
        await started.promise;
        second = fetchBorrowedAccountEncryptionCurrentness(credentials, { request: otherRequest, readTransport: otherTransport });
        // Currentness sends its explicit bearer. The captured credential still partitions lending.
        await vi.waitFor(() => expect(wire).toEqual([`Bearer ${oldToken}`, `Bearer ${oldToken}`]));
        await expect(second).resolves.toMatchObject({ updatedAt: 2 });
    } finally {
        release.resolve();
        await Promise.allSettled(second ? [first, second] : [first]);
    }
    await expect(first).resolves.toMatchObject({ updatedAt: 1 });
});

it('gives a successor Account its own currentness read while the retired reply is held', async () => {
    const { fetchBorrowedAccountEncryptionCurrentness } = await import('@/sync/api/account/apiAccountEncryptionMode');
    const successor = { token: createAccountTokenForTests('successor-account', signIn) };
    const release = createDeferred<void>();
    const started = createDeferred<void>();
    const wire: Array<string | null> = [];
    setRuntimeFetch(async (input, init) => {
        if (new URL(String(input)).pathname !== '/v1/account/encryption/currentness') return Response.json({});
        const bearer = new Headers(init?.headers).get('authorization');
        wire.push(bearer);
        if (bearer === `Bearer ${oldToken}`) {
            started.resolve();
            await release.promise;
            return Response.json(createPlainAccountEncryptionCurrentnessFixture({ updatedAt: 1 }));
        }
        return Response.json(createPlainAccountEncryptionCurrentnessFixture({ updatedAt: 2 }));
    });
    socketBoundary.autoConnect = false;
    const oldBinding = prepare();
    const retired = fetchBorrowedAccountEncryptionCurrentness({ token: oldToken }, oldBinding);
    const retiredOutcome = retired.catch((error: unknown) => error);
    try {
        await started.promise;
        await TokenStorage.setCredentials(successor);
        const replacement = fetchBorrowedAccountEncryptionCurrentness(successor, prepare(successor.token));
        await expect(replacement).resolves.toMatchObject({ updatedAt: 2 });
        expect(wire).toEqual([`Bearer ${oldToken}`, `Bearer ${successor.token}`]);
    } finally {
        release.resolve();
        expect(await retiredOutcome).toBeInstanceOf(StaleServerGenerationError);
    }
});

it('issues a new currentness read after an earlier read was refused', async () => {
    const { fetchBorrowedAccountEncryptionCurrentness } = await import('@/sync/api/account/apiAccountEncryptionMode');
    let reads = 0;
    setRuntimeFetch(async input => {
        if (new URL(String(input)).pathname !== '/v1/account/encryption/currentness') return Response.json({});
        reads += 1;
        if (reads === 1) return Response.json({ error: 'forbidden' }, { status: 403 });
        return Response.json(createPlainAccountEncryptionCurrentnessFixture({ updatedAt: 2 }));
    });
    socketBoundary.autoConnect = false;
    const binding = prepare();
    const read = () => fetchBorrowedAccountEncryptionCurrentness({ token: oldToken }, binding);
    await expect(read()).rejects.toMatchObject({ status: 403 });
    await expect(read()).resolves.toMatchObject({ updatedAt: 2 });
    expect(reads).toBe(2);
});


it('does not publish a retired Machine census as an unavailable Home and settles its replacement', async () => {
    const initialState = syncStorage.getState();
    const retired = prepare();
    const replacement = prepare();
    const serverId = replacement.target.serverId;
    const row = createPlainMachineRowFixture({ id: 'restored-machine', accountId: 'session-account' });
    setRuntimeFetch(async input => new URL(String(input)).pathname === '/v1/machines'
        ? Response.json([row]) : Response.json({}));
    syncStorage.setState({ machines: {}, machineListByServerId: {}, machineListStatusByServerId: { [serverId]: 'loading' } });
    const params = {
        credentials: { token: oldToken },
        encryption: null,
        expectedAccountMode: 'plain' as const,
        machineDataKeys: new Map(),
        sourceServerId: serverId,
        throwOnError: true,
        applyMachines: (machines: Parameters<typeof initialState.applyMachines>[0], replace: boolean) =>
            syncStorage.getState().applyMachines(machines, replace, { sourceServerId: serverId }),
        onListComplete: () => syncStorage.getState().markMachineListSettled(serverId),
        onListUnavailable: () => syncStorage.getState().markMachineListUnavailable(serverId),
    };
    try {
        await fetchAndApplyMachines({ ...params, readTransport: retired.readTransport }).catch(error => {
            if (!(error instanceof StaleServerGenerationError)) throw error;
        });
        expect(syncStorage.getState().machineListStatusByServerId[serverId]).toBe('loading');
        await fetchAndApplyMachines({ ...params, readTransport: replacement.readTransport });
        expect(syncStorage.getState().machineListStatusByServerId[serverId]).toBe('idle');
        expect(syncStorage.getState().machines[row.id]?.availability?.kind).toBe('available');
        setRuntimeFetch(async input => new URL(String(input)).pathname === '/v1/machines'
            ? Response.json({ error: 'invalid_request' }, { status: 400 }) : Response.json({}));
        await expect(fetchAndApplyMachines({ ...params, readTransport: replacement.readTransport }))
            .rejects.toBeInstanceOf(Error);
        expect(syncStorage.getState().machineListStatusByServerId[serverId]).toBe('error');
    } finally {
        syncStorage.setState(initialState, true);
    }
});

it('negotiates compact Usage reads through the prepared socket transport Home', async () => {
    const { target, readTransport } = prepare();
    const input = UsageAnalyticsQueryBatchRequestSchema.parse({
        queries: [{ dateRange: { startMs: 0, endMs: 1000 } }],
        contributionQueries: [], sessionQueries: [],
    });
    primeServerFeaturesSnapshot({ serverId: target.serverId, snapshot: { status: 'ready',
        features: createRootLayoutFeaturesResponse({ features: { usage: { compactBatch: { enabled: true } } } }) } });
    const bodies: unknown[] = [];
    setRuntimeFetch(async (url, init) => {
        if (new URL(String(url)).pathname === '/v2/usage/query-batch') {
            bodies.push(JSON.parse(String(init?.body)));
            return Response.json({ v: 1, results: [] });
        }
        return Response.json({});
    });
    try {
        await queryUsageAnalyticsBatch({ token: oldToken }, input, {
            readTransport, signal: new AbortController().signal, onChunk() {},
        });
        expect(bodies).toEqual([input]);
    } finally {
        resetServerFeaturesClientForTests();
    }
});

it('asks the Account census for Machine access classes once its Home advertises the read', async () => {
    const initialState = syncStorage.getState();
    resetServerFeaturesClientForTests();
    const { target, readTransport } = prepare();
    const features = createRootLayoutFeaturesResponse();
    expect(tryWriteServerEnabledBitInPlace(features, 'machines.accessClassRead', true)).toBe(true);
    const row = createPlainMachineRowFixture({ id: 'classed-machine', accountId: 'session-account' });
    const asked: Array<string | null> = [];
    let featureReads = 0;
    setRuntimeFetch(async (input, init) => {
        const { pathname } = new URL(input instanceof Request ? input.url : String(input));
        if (pathname === '/v1/features' || pathname === '/v1/features/authenticated') {
            featureReads++;
            return Response.json(features);
        }
        if (pathname !== '/v1/machines') return Response.json({});
        asked.push(new Headers(input instanceof Request ? input.headers : init?.headers).get(MACHINE_ACCESS_CLASS_HTTP_HEADER_V1));
        return Response.json([{ ...row, accessClass: 'restricted' }]);
    });
    try {
        // The app reads its Home's features before the Machine census.
        expect((await getServerFeaturesSnapshot({ serverId: target.serverId })).status).toBe('ready');
        expireServerFeaturesSnapshotForReconnect({ serverId: target.serverId });
        await fetchAndApplyMachines({ credentials: { token: oldToken }, encryption: null, expectedAccountMode: 'plain',
            machineDataKeys: new Map(), sourceServerId: target.serverId, throwOnError: true, readTransport,
            applyMachines: (machines, replace) => syncStorage.getState().applyMachines(machines, replace, { sourceServerId: target.serverId }) });
        expect(asked).toEqual(['1']);
        expect(featureReads).toBe(1);
        expect(syncStorage.getState().machines[row.id]?.accessClass).toBe('restricted');
    } finally {
        syncStorage.setState(initialState, true);
        resetServerFeaturesClientForTests();
    }
});

function parts(init?: RequestInit) {
    const demand = SessionReadBatchRequestV1Schema.parse(JSON.parse(String(init?.body)));
    return Response.json({ results: demand.sessionIds.map(sessionId => ({ sessionId,
        detail: { status: 200, body: { session: createPlainSessionCurrentProjectionRecordFixture({ id: sessionId }) } },
        ...(demand.includeTurns !== false ? { turns: { status: 200, body: { v: 1, sessionId, updatedAt: 1, turns: [] } } } : {}),
    })) });
}

it.each([
    { method: 'GET', path: '/v2/sessions/session', body: undefined },
    { method: 'POST', path: '/v2/sessions/read-batch', body: { sessionIds: ['session'], includeSnapshot: true, includeTurns: false } },
    { method: 'POST', path: '/v1/artifacts/read', body: { artifactIds: ['artifact'] } },
    { method: 'POST', path: '/v1/machines/read-batch', body: { machineIds: ['machine'] } },
] as const)('recovers a prepared $method $path read once after a 401 and retains the replacement bearer without user interaction', async ({ method, path, body }) => {
    const authorizations: Array<string | null> = [];
    const init = { method, ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) };
    setRuntimeFetch(async (input, init) => {
        if (new URL(String(input)).pathname !== path) return Response.json({});
        authorizations.push(new Headers(init?.headers).get('Authorization'));
        if (authorizations.length === 1) {
            await TokenStorage.setCredentials({ token: newToken });
            return Response.json({ error: 'invalid_token' }, { status: 401 });
        }
        if (path === '/v2/sessions/read-batch') return parts(init);
        if (method === 'GET') return Response.json({ session: createPlainSessionCurrentProjectionRecordFixture({ id: 'session' }) });
        return path === '/v1/artifacts/read'
            ? Response.json({ items: [{ artifactId: 'artifact', ok: false, error: 'artifact_not_found', status: 404, retryable: false }] })
            : Response.json({ results: [{ machineId: 'machine', status: 'not_found' }] });
    });
    const binding = prepare();
    if (path === '/v2/sessions/read-batch') {
        await expect(readSessionByIdHttp({ ...binding, sessionId: 'session', token: oldToken, retry: 'none' }))
            .resolves.toMatchObject({ ok: true, body: { session: { id: 'session' } } });
    } else {
        await expect(binding.request(path, init, { retry: 'none' }, async (response) => ({ status: response.status, body: await response.json() })))
            .resolves.toMatchObject({ status: 200, body: method === 'GET' ? { session: { id: 'session' } }
                : path === '/v1/artifacts/read' ? { items: [{ artifactId: 'artifact' }] } : { results: [{ machineId: 'machine' }] } });
    }
    expect(authorizations).toEqual([`Bearer ${oldToken}`, `Bearer ${newToken}`]);
    expect(await TokenStorage.getCredentials()).toEqual({ token: newToken });
    await expect(apiSocket.request(path, init, { retry: 'none' }))
        .resolves.toHaveProperty('status', 200);
    expect(authorizations.at(-1)).toBe(`Bearer ${newToken}`);
});

it('does not lend an incumbent pending Session read to an identical-fields reinitialized prepared configuration', async () => {
    const issued = createDeferred<void>();
    const release = createDeferred<void>();
    let reads = 0;
    setRuntimeFetch(async (input, init) => {
        if (new URL(String(input)).pathname !== '/v2/sessions/read-batch') return Response.json({});
        reads += 1;
        if (reads === 1) { issued.resolve(); await release.promise; }
        return parts(init);
    });
    const firstBinding = prepare();
    const first = readSessionByIdHttp({ ...firstBinding, sessionId: 'session', token: oldToken, retry: 'none' })
        .then(() => 'disclosed', () => 'retired');
    await issued.promise;
    const nextBinding = prepare();
    const next = readSessionByIdHttp({ ...nextBinding, sessionId: 'session', token: oldToken, retry: 'none' })
        .catch(error => ({ error }));
    try {
        await vi.waitFor(() => expect(reads).toBe(2));
    } finally { release.resolve(); await Promise.all([first, next]); }
    await expect(first).resolves.toBe('retired');
    await expect(next).resolves.toMatchObject({ ok: true, body: { session: { id: 'session' } } });
});

it.each([
    { sameSignIn: true, detail: 'retains a prepared Session read through renewal while its socket is stopped' },
    { sameSignIn: false, detail: 'retires a released Plain credential capture when a new sign-in replaces it while its socket is stopped' },
])('$detail', async ({ sameSignIn }) => {
    const original = sameSignIn ? oldToken : createAccountTokenForTests(accountId);
    if (!sameSignIn) await TokenStorage.setCredentials({ token: original });
    const authorizations: string[] = [];
    setRuntimeFetch(async (input, init) => {
        if (new URL(String(input)).pathname !== '/v2/sessions/session') return Response.json({});
        const bearer = new Headers(init?.headers).get('authorization');
        authorizations.push(bearer === `Bearer ${original}` ? 'original' : bearer === `Bearer ${newToken}` ? 'renewed' : 'unexpected');
        if (authorizations.length === 1) {
            await TokenStorage.setCredentials({ token: newToken });
            return Response.json({ error: 'invalid_token' }, { status: 401 });
        }
        return Response.json({ session: createPlainSessionCurrentProjectionRecordFixture({ id: 'session' }) });
    });
    const binding = prepare(original);
    apiSocket.disconnect({ preserveHttpRequests: true });
    const read = () => binding.readTransport.read('/v2/sessions/session', { method: 'GET' }, { retry: 'none' },
        async (response): Promise<unknown> => await response.json());
    if (sameSignIn) {
        await expect(read()).resolves.toMatchObject({ session: { id: 'session' } });
        expect(authorizations).toEqual(['original', 'renewed']);
        await expect(read()).resolves.toMatchObject({ session: { id: 'session' } });
        expect(authorizations).toEqual(['original', 'renewed', 'renewed']);
    } else {
        await expect(read()).rejects.toMatchObject({ name: 'StaleServerGenerationError' });
        await expect(read()).rejects.toMatchObject({ name: 'StaleServerGenerationError' });
        expect(authorizations).toEqual(['original']);
    }
});

it('uses the installed incumbent origin for a logical active read and refuses a mismatched basis before issuing HTTP', async () => {
    const snapshot = getActiveServerSnapshot();
    const target = { endpoint, serverId: snapshot.serverId, generation: snapshot.generation };
    const incumbentOrigin = 'http://127.0.0.1:47231';
    apiSocket.initialize({ ...target, runtimeOrigin: incumbentOrigin, carrier: 'iroh',
        token: oldToken, credentials: { token: oldToken } }, null);
    const reads: string[] = [];
    setRuntimeFetch(async input => {
        if (new URL(String(input)).pathname !== '/v2/sessions/session') return Response.json({});
        reads.push(String(input));
        return Response.json({ session: createPlainSessionCurrentProjectionRecordFixture({ id: 'session' }) });
    });
    const transport = apiSocket.createReadTransportForActiveServer(target);
    if (!transport) throw new Error('Expected the installed active read transport');
    await expect(transport.read('/v2/sessions/session', { method: 'GET' }, { retry: 'none' }, async response => await response.json()))
        .resolves.toMatchObject({ session: { id: 'session' } });
    expect(reads).toEqual([`${incumbentOrigin}/v2/sessions/session`]);
    for (const mismatch of [
        { ...target, serverId: 'another-home' },
        { ...target, generation: target.generation + 1 },
        { ...target, endpoint: 'https://another-home.example.test' },
    ]) {
        expect(() => apiSocket.createReadTransportForActiveServer(mismatch)).toThrow(StaleServerGenerationError);
    }
    expect(reads).toHaveLength(1);
});

it('follows a same-Home native listener restart for a prepared Sync request instead of refusing it forever', async () => {
    const snapshot = getActiveServerSnapshot();
    const target = { endpoint, serverId: snapshot.serverId, generation: snapshot.generation };
    const firstListener = 'http://127.0.0.1:47231';
    const restartedListener = 'http://127.0.0.1:47299';
    const runtimeTarget = captureActiveServerRuntimeTarget();
    expect(publishActiveServerRuntimeOrigin({ target: runtimeTarget, leaseId: 'home-lease', runtimeOrigin: firstListener, carrier: 'iroh' })).toBe(true);
    apiSocket.initialize({ ...target, runtimeOrigin: firstListener, carrier: 'iroh', token: oldToken, credentials: { token: oldToken } }, null);
    const reads: string[] = [];
    setRuntimeFetch(async input => {
        if (new URL(String(input)).pathname !== '/v2/changes') return Response.json({});
        reads.push(String(input));
        return Response.json({ changes: [], nextCursor: 0 });
    });
    // Sync captures its applied target once per apply, as `createAppliedTransportRequest` does.
    const prepared = apiSocket.createRequestForPreparedTarget({ ...target, runtimeOrigin: firstListener, carrier: 'iroh' });
    // The native supervisor restarts the same lease's loopback listener: same Home, generation and carrier.
    expect(publishActiveServerRuntimeOrigin({ target: runtimeTarget, leaseId: 'home-lease', runtimeOrigin: restartedListener, carrier: 'iroh' })).toBe(true);
    const response = await prepared('/v2/changes', { method: 'GET' }, { retry: 'none' });
    expect(response.ok).toBe(true);
    expect(reads.map(read => new URL(read).origin)).toEqual([restartedListener]);
    // A different Home generation still refuses before issuing HTTP.
    const otherGeneration = apiSocket.createRequestForPreparedTarget({ ...target, generation: target.generation + 1, runtimeOrigin: restartedListener, carrier: 'iroh' });
    await expect(otherGeneration('/v2/changes', { method: 'GET' }, { retry: 'none' })).rejects.toBeInstanceOf(StaleServerGenerationError);
    expect(reads).toHaveLength(1);
});
