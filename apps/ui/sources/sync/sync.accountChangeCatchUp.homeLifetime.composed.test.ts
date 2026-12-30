import { createPredecessorSessionOwnerWriteContentFixture } from '@/dev/testkit/fixtures/sessionDisplayFixtures';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
// Load the Account fixture before modules that depend on its platform boundaries.
import { ACCOUNT_ID, ACCOUNT_TOKEN, type SyncAccountChangeWakeSchedulingHarness, account, accountChangeWake, changesResponse, domainHttp, jsonResponse, prepareAccountChangeWakeSchedulingHarness, profileResponseGate, restoreTestAccount, sockets, syncRuntime } from './accountChangeCatchUpTestFixture';
import { describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { createMachineReadBatchResponseFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createServerAccountConnectionProbeHttpResponse } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createPlainSessionWithDisplayRecordFixture } from '@/dev/testkit/fixtures/sessionDisplayFixtures';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/refreshCredential';
import { ACCOUNT_TOKEN_FOR_TESTS_EXPIRES_AT_SECONDS, createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';

function createSignInRenewalFixture() {
    return {
        credentials: {
            token: createAccountTokenForTests(ACCOUNT_ID, { currentAccount: true, signInId: 'original-sign-in' }),
            refreshCredential: 'hpr1.original-sign-in.' + 'A'.repeat(43),
        },
        successor: {
            token: createAccountTokenForTests(ACCOUNT_ID, {
                currentAccount: true, signInId: 'original-sign-in',
                expiresAtSeconds: ACCOUNT_TOKEN_FOR_TESTS_EXPIRES_AT_SECONDS + 60,
            }),
            refreshCredential: 'hpr1.original-sign-in.' + 'B'.repeat(43),
        },
    };
}

describe('sync AccountChange catch-up projection · Home lifetimes', () => {
    it('keeps the applied Account lifetime and in-flight reads through same-Home auth refreshes', async () => {
        await restoreTestAccount({ mountAuth: true });
        const { captureActiveServerAccountScopeLifetime } = await import('./domains/scope/activeServerAccountScope');
        const { getCurrentAuth } = await import('@/auth/context/currentAuth');
        const { serverFetch } = await import('./http/client');
        const { profileParse } = await import('./domains/profiles/profile');
        const { storage } = await import('./domains/state/storage');
        const lifetime = captureActiveServerAccountScopeLifetime();
        const auth = getCurrentAuth();
        if (!lifetime || !auth) throw new Error('Restoration must establish the mounted Account');
        const requestIssued = createDeferred<void>();
        const releaseProfile = createDeferred<void>();
        profileResponseGate.mockImplementationOnce(async () => {
            requestIssued.resolve();
            await releaseProfile.promise;
        });
        const pendingProfile = serverFetch('/v1/account/profile', { method: 'GET' }, { retry: 'none' })
            .then(async response => profileParse(await response.json()));
        // Keep rejected transport promises observed while the held HTTP boundary is released.
        void pendingProfile.catch(() => undefined);
        try {
            await requestIssued.promise;
            await act(async () => {
                await auth.refreshFromActiveServer();
                await auth.refreshFromActiveServer();
                storage.getState().activateProfileScope({ ...lifetime.scope });
            });
            expect(captureActiveServerAccountScopeLifetime()).toBe(lifetime);
            expect(lifetime.isCurrent()).toBe(true);
            releaseProfile.resolve();
            await expect(pendingProfile).resolves.toMatchObject({ id: ACCOUNT_ID });
            expect(storage.getState().isDataReady).toBe(true);
        } finally {
            releaseProfile.resolve();
            await pendingProfile.catch(() => undefined);
        }
    });

    it('uses the renewed sign-in for every Account transport request after Home refresh succeeds', async () => {
        const { credentials, successor } = createSignInRenewalFixture();
        let refreshes = 0;
        let refreshSucceeded = false;
        const postRefreshUses: Array<Readonly<{ path: string; bearer: 'launch' | 'successor' }>> = [];
        await restoreTestAccount({
            credentials,
            mountAuth: true,
            connectedSocket: true,
            requestOwnsReachabilityProbes: true,
            physicalRequest: (url, init) => {
                const { pathname: path } = new URL(url);
                if (path === ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1) {
                    refreshes += 1;
                    refreshSucceeded = true;
                    return Promise.resolve(jsonResponse(successor));
                }
                if (refreshSucceeded) {
                    const bearer = new Headers(init?.headers).get('authorization');
                    if (bearer === `Bearer ${credentials.token}`) {
                        postRefreshUses.push({ path, bearer: 'launch' });
                        return Promise.resolve(Response.json({ error: 'invalid_token' }, { status: 401 }));
                    }
                    if (bearer === `Bearer ${successor.token}`) postRefreshUses.push({ path, bearer: 'successor' });
                }
                const probe = createServerAccountConnectionProbeHttpResponse(path);
                if (probe) return Promise.resolve(probe);
                if (path === '/v1/machines/read-batch') {
                    return Promise.resolve(createMachineReadBatchResponseFixture(init?.body, () => null));
                }
            },
        });
        if (!account || !syncRuntime) throw new Error('Expected the applied Home transport');
        const { serverId, home: { serverUrl } } = account;
        const { captureActiveServerAccountScopeLifetime } = await import('./domains/scope/activeServerAccountScope');
        const { getCurrentAuth } = await import('@/auth/context/currentAuth');
        const { refreshStoredCredentialsForServer } = await import('@/auth/storage/refreshStoredCredentials');
        const { invalidateAccountEncryptionModeCache } = await import('./api/account/apiAccountEncryptionMode');
        const { readMachineRows } = await import('./api/machines/machineRowsApi');
        const { apiSocket } = await import('./api/session/apiSocket');
        const { getAppliedActiveServerSnapshot } = await import('./runtime/orchestration/appliedActiveServerRuntime');
        const { invalidateAllServerReachabilitySupervisors } = await import('./runtime/connectivity/serverReachabilitySupervisorPool');
        const { generation, serverUrl: endpoint } = getAppliedActiveServerSnapshot();
        const readTransport = apiSocket.createReadTransportForActiveServer({ serverId, endpoint, generation });
        if (!readTransport) throw new Error('Expected the applied Machine row transport');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the applied Account lifetime');
        const harness = syncRuntime as unknown as SyncAccountChangeWakeSchedulingHarness;
        await expect(harness.resumeViaChanges({ accountId: ACCOUNT_ID, waitController: new AbortController() })).resolves.toMatchObject({ status: 'ok' });
        await act(async () => {
            const renewed = await refreshStoredCredentialsForServer({ serverUrl, serverId, credentials, force: true });
            expect(renewed?.token === successor.token).toBe(true);
            expect(renewed?.refreshCredential === successor.refreshCredential).toBe(true);
        });
        const published = getCurrentAuth()?.credentials;
        if (!published) throw new Error('Expected the published Account credential');
        expect(published.token === successor.token).toBe(true);
        expect(captureActiveServerAccountScopeLifetime()).toBe(lifetime);

        const ordinaryRead = await Promise.allSettled([readMachineRows({ readTransport, machineIds: ['missing-machine'] })]);
        const automaticPings = () => postRefreshUses.filter(request => request.path === '/v1/auth/ping');
        const pingsBeforeWake = automaticPings().length;

        const sync = syncRuntime;
        let outcomes: PromiseSettledResult<unknown>[] = [];
        await act(async () => {
            const readSocketCurrentness = async () => {
                invalidateAccountEncryptionModeCache({ serverId, reason: 'transport-withdrawal' });
                const observation = sync.getAccountEncryptionObservationBinding(published, serverId);
                if (!observation) throw new Error('Expected the applied socket currentness observation');
                return await observation.readWitness();
            };
            outcomes = await Promise.allSettled([
                harness.resumeViaChanges({ accountId: ACCOUNT_ID, waitController: new AbortController() }),
                readSocketCurrentness(),
            ] as const);
            await invalidateAllServerReachabilitySupervisors();
        });
        const pingsAfterWake = automaticPings();
        const dialCount = sockets.length;
        let dial: PromiseSettledResult<void> | undefined;
        await act(async () => {
            apiSocket.disconnect({ preserveHttpRequests: true });
            apiSocket.connect();
            [dial] = await Promise.allSettled([waitForHomeGovernance(() => {
                const newSyncDial = sockets.slice(dialCount).find(socket => socket.connected
                    && typeof socket.auth === 'object' && socket.auth.clientPurpose === 'sync');
                expect(Boolean(newSyncDial && typeof newSyncDial.auth === 'object'
                    && newSyncDial.auth.token === published.token)).toBe(true);
            })]);
        });
        expect(postRefreshUses.filter(request => request.bearer === 'launch')).toEqual([]);
        expect(postRefreshUses.filter(request => request.bearer === 'successor').map(request => request.path))
            .toEqual(expect.arrayContaining(['/v2/changes', '/v1/machines/read-batch', '/v1/account/encryption/currentness', '/v1/auth/ping']));
        expect(outcomes[0]).toMatchObject({ status: 'fulfilled', value: { status: 'ok' } });
        expect(ordinaryRead[0]).toMatchObject({ status: 'fulfilled', value: new Map([['missing-machine', null]]) });
        expect(outcomes[1]).toMatchObject({ status: 'fulfilled', value: { mode: 'plain' } });
        expect(pingsBeforeWake).toBe(0);
        expect(pingsAfterWake).toEqual([{ path: '/v1/auth/ping', bearer: 'successor' }]);
        expect(dial?.status).toBe('fulfilled');
        expect(refreshes).toBe(1);
    });

    it('uses the successor when a cold Home renews before its socket configuration exists', async () => {
        const { credentials: bearer, successor } = createSignInRenewalFixture();
        const credentials = {
            ...bearer,
            // A plaintext Home can still have historical data-key custody, which
            // performs the real pre-socket Account currentness read on restore.
            encryption: { publicKey: 'public', machineKey: 'machine' },
            custody: 'historical' as const,
        };
        const { getActiveServerSnapshot } = await import('./domains/server/serverRuntime');
        const { isAppliedActiveServerRuntimeAvailable } = await import('./runtime/orchestration/appliedActiveServerRuntime');
        const { refreshStoredCredentialsForServer } = await import('@/auth/storage/refreshStoredCredentials');
        let coldRenewal = false;
        let renewalCalls = 0;
        const changeBearers: Array<'launch' | 'successor' | 'unexpected'> = [];
        await restoreTestAccount({
            credentials,
            physicalRequest: (url, init) => {
                const { pathname: path } = new URL(url);
                if (path === ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1) {
                    renewalCalls += 1;
                    return Promise.resolve(jsonResponse(successor));
                }
                if (path === '/v1/account/encryption/currentness' && !coldRenewal) {
                    coldRenewal = true;
                    expect(isAppliedActiveServerRuntimeAvailable()).toBe(false);
                    const { serverId, serverUrl } = getActiveServerSnapshot();
                    return refreshStoredCredentialsForServer({ serverId, serverUrl, credentials, force: true }).then(renewed => {
                        expect(renewed?.token === successor.token).toBe(true);
                        return jsonResponse(createPlainAccountEncryptionCurrentnessFixture());
                    });
                }
                if (path === '/v2/changes' && isAppliedActiveServerRuntimeAvailable()) {
                    const auth = new Headers(init?.headers).get('authorization');
                    changeBearers.push(auth === `Bearer ${successor.token}` ? 'successor'
                        : auth === `Bearer ${credentials.token}` ? 'launch' : 'unexpected');
                    if (auth === `Bearer ${credentials.token}`) return Promise.resolve(Response.json({ error: 'invalid_token' }, { status: 401 }));
                }
            },
        });
        if (!syncRuntime) throw new Error('Expected the applied Home transport');
        const harness = syncRuntime as unknown as SyncAccountChangeWakeSchedulingHarness;
        const [catchUp] = await Promise.allSettled([harness.resumeViaChanges({ accountId: ACCOUNT_ID, waitController: new AbortController() })]);
        expect(coldRenewal).toBe(true);
        expect(renewalCalls).toBe(1);
        expect(changeBearers.length).toBeGreaterThan(0);
        expect(changeBearers.every(bearer => bearer === 'successor')).toBe(true);
        expect(catchUp).toMatchObject({ status: 'fulfilled', value: { status: 'ok' } });
    });

    it.each(['before write', 'write preflight'] as const)('preserves the definitive write refusal after renewal at %s', async renewal => {
        const { credentials: bearer, successor } = createSignInRenewalFixture();
        const now = Date.now();
        const credentials = {
            ...bearer,
            token: createAccountTokenForTests(ACCOUNT_ID, {
                currentAccount: true, signInId: 'original-sign-in', expiresAtSeconds: Math.floor(now / 1000) + 3600,
            }),
        };
        let refreshes = 0;
        const writeBearers: Array<'successor' | 'other'> = [];
        await restoreTestAccount({
            credentials,
            mountAuth: true,
            physicalRequest: (url, init) => {
                const { pathname: path } = new URL(url);
                if (path === ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1) {
                    refreshes += 1;
                    return Promise.resolve(refreshes === 1 ? jsonResponse(successor) : Response.json({ error: 'invalid_refresh_credential' }, { status: 401 }));
                }
                if (path === '/v1/artifacts/missing-artifact' && init?.method === 'POST') {
                    const bearer = new Headers(init.headers).get('authorization');
                    writeBearers.push(bearer === `Bearer ${successor.token}` ? 'successor' : 'other');
                    return Promise.resolve(Response.json({ error: 'invalid_token' }, { status: 401 }));
                }
            },
        });
        if (!account) throw new Error('Expected the applied Home transport');
        const { serverId, home: { serverUrl } } = account;
        const { refreshStoredCredentialsForServer } = await import('@/auth/storage/refreshStoredCredentials');
        const { apiSocket } = await import('./api/session/apiSocket');
        const { getCurrentAuth } = await import('@/auth/context/currentAuth');
        if (renewal === 'before write') {
            await act(async () => {
                await refreshStoredCredentialsForServer({ serverUrl, serverId, credentials, force: true });
            });
            expect(getCurrentAuth()?.credentials?.token === successor.token).toBe(true);
        }
        let write: PromiseSettledResult<Response> | undefined;
        const clock = renewal === 'write preflight' ? vi.spyOn(Date, 'now').mockReturnValue(now + 3_540_000) : undefined;
        try {
            await act(async () => {
                [write] = await Promise.allSettled([
                    apiSocket.request('/v1/artifacts/missing-artifact', { method: 'POST' }, { retry: 'none' }),
                ]);
            });
        } finally { clock?.mockRestore(); }
        expect(refreshes).toBe(2);
        expect(writeBearers).toEqual(['successor']);
        expect(write).toMatchObject({ status: 'fulfilled', value: { status: 401 } });
    });

    it('retires the applied Account lifetime when the same Home signs in again', async () => {
        const credentials = {
            token: createAccountTokenForTests(ACCOUNT_ID, { currentAccount: true, signInId: 'original-sign-in' }),
        };
        const replacement = {
            token: createAccountTokenForTests(ACCOUNT_ID, { currentAccount: true, signInId: 'replacement-sign-in' }),
        };
        await restoreTestAccount({ credentials, mountAuth: true });
        if (!account) throw new Error('Expected the applied Home transport');
        const { serverId, home: { serverUrl } } = account;
        const { captureActiveServerAccountScopeLifetime } = await import('./domains/scope/activeServerAccountScope');
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the applied Account lifetime');
        expect(lifetime.isCurrent()).toBe(true);
        await act(async () => {
            await expect(TokenStorage.setCredentialsForServerUrl(serverUrl, {
                serverId, expectedCredentials: credentials,
            }, replacement)).resolves.toBe(true);
        });
        expect(lifetime.isCurrent()).toBe(false);
    });

    it('withdraws an old Account read when another person signs in at the same Home URL', async () => {
        const credentials = { token: createAccountTokenForTests(ACCOUNT_ID, { currentAccount: true, signInId: 'original-sign-in' }) };
        const replacement = { token: createAccountTokenForTests('other-person', { currentAccount: true, signInId: 'other-sign-in' }) };
        let rowRequests = 0;
        await restoreTestAccount({
            credentials,
            mountAuth: true,
            runtimeRequest: (path, init) => {
                if (path !== '/v1/machines/read-batch') return;
                rowRequests += 1;
                return createMachineReadBatchResponseFixture(init?.body, () => null);
            },
        });
        if (!account) throw new Error('Expected the applied Home transport');
        const { serverId, home: { serverUrl } } = account;
        const { captureActiveServerAccountScopeLifetime } = await import('./domains/scope/activeServerAccountScope');
        const { areServerProfileIdentifiersEquivalent, upsertServerProfile } = await import('./domains/server/serverProfiles');
        const { apiSocket } = await import('./api/session/apiSocket');
        const { readMachineRows } = await import('./api/machines/machineRowsApi');
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const { getAppliedActiveServerSnapshot } = await import('./runtime/orchestration/appliedActiveServerRuntime');
        const { switchConnectionToActiveServer } = await import('./runtime/orchestration/connectionManager');
        const { generation, serverUrl: endpoint } = getAppliedActiveServerSnapshot();
        const oldCommand = apiSocket.createRequestForPreparedTarget({ serverId, endpoint, generation });
        const lifetime = captureActiveServerAccountScopeLifetime();
        const readTransport = apiSocket.createReadTransportForActiveServer({ serverId, endpoint, generation });
        if (!lifetime || !readTransport) throw new Error('Expected the applied Account read');
        const sameHome = await upsertServerProfile({ serverUrl });
        expect(areServerProfileIdentifiersEquivalent(sameHome.id, serverId)).toBe(true);
        await expect(readMachineRows({ readTransport, machineIds: ['missing-machine'] }))
            .resolves.toEqual(new Map([['missing-machine', null]]));
        const admittedRequests = rowRequests;
        expect(admittedRequests).toBeGreaterThan(0);

        await act(async () => {
            await expect(TokenStorage.setCredentialsForServerUrl(serverUrl, {
                serverId: sameHome.id, expectedCredentials: credentials,
            }, replacement)).resolves.toBe(true);
        });
        expect(lifetime.isCurrent()).toBe(false);
        const [oldRead] = await Promise.allSettled([readMachineRows({ readTransport, machineIds: ['missing-machine'] })]);
        expect(oldRead?.status).toBe('rejected');
        expect(rowRequests).toBe(admittedRequests);

        await act(async () => {
            await switchConnectionToActiveServer();
        });
        expect(getAppliedActiveServerSnapshot().generation).toBe(generation);
        const replacementCommand = apiSocket.createRequestForPreparedTarget({ serverId, endpoint, generation });
        await expect(readMachineRows({ request: replacementCommand, machineIds: ['missing-machine'] }))
            .resolves.toEqual(new Map([['missing-machine', null]]));
        const afterReplacement = rowRequests;
        await expect(readMachineRows({ request: oldCommand, machineIds: ['missing-machine'] })).rejects.toMatchObject({
            name: 'StaleServerGenerationError',
        });
        expect(rowRequests).toBe(afterReplacement);
    });

    it('keeps mounted Account-mode disclosure through Settings and Connected Service changes', async () => {
        const harness = await prepareAccountChangeWakeSchedulingHarness();
        const { captureActiveServerAccountScopeLifetime } = await import('./domains/scope/activeServerAccountScope');
        const { getAccountEncryptionModeCacheRevision } = await import('./api/account/apiAccountEncryptionMode');
        const { usePluginSurfaceAccountEncryptionMode } = await import('@/components/plugins/surfaces/pluginSurfaceContext');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime || !harness.credentials) throw new Error('Restoration must establish the Account');
        const credentials = harness.credentials;
        const disclosures: Array<ReturnType<typeof usePluginSurfaceAccountEncryptionMode>> = [];
        const hook = await renderHook(() => {
            const mode = usePluginSurfaceAccountEncryptionMode({ accountLifetime: lifetime, credentials });
            disclosures.push(mode);
            return mode;
        });
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent()).toEqual({ status: 'ready', mode: 'plain' }));
            disclosures.length = 0;
            const revision = getAccountEncryptionModeCacheRevision();
            changesResponse.mockResolvedValueOnce({
                changes: [
                    { cursor: 1, kind: 'account', entityId: 'self', changedAt: 1, hint: { connectedServices: true } },
                    { cursor: 2, kind: 'account', entityId: 'self', changedAt: 2, hint: { settingsVersion: 1 } },
                ],
                nextCursor: '2',
            });
            await act(async () => {
                await expect(harness.resumeViaChanges({ accountId: ACCOUNT_ID, waitController: new AbortController() })).resolves.toMatchObject({ status: 'ok' });
            });
            expect(disclosures.every(disclosure => disclosure.status === 'ready' && disclosure.mode === 'plain')).toBe(true);
            expect(getAccountEncryptionModeCacheRevision()).toBe(revision);
            expect(hook.getCurrent()).toEqual({ status: 'ready', mode: 'plain' });
            expect(harness.changesCursor).toBe('2');
            // A migration changes both Settings and mode. Its extra hint must
            // not be mistaken for an ordinary Settings write.
            disclosures.length = 0;
            changesResponse.mockResolvedValueOnce({
                changes: [{ cursor: 3, kind: 'account', entityId: 'self', changedAt: 3,
                    hint: { settingsVersion: 2, accountEncryptionTransitionId: 'transition-1' } }],
                nextCursor: '3',
            });
            await act(async () => {
                await expect(harness.resumeViaChanges({ accountId: ACCOUNT_ID, waitController: new AbortController() })).resolves.toMatchObject({ status: 'ok' });
            });
            expect(disclosures).toContainEqual({ status: 'loading' });
            expect(getAccountEncryptionModeCacheRevision()).toBeGreaterThan(revision);
            await waitForHomeGovernance(() => expect(hook.getCurrent()).toEqual({ status: 'ready', mode: 'plain' }));
        } finally {
            await hook.unmount();
        }
    });

    it('publishes a fetched AccountChange and its kind to the Home whose cursor was read when focus changes in flight', async () => {
        const harness = await prepareAccountChangeWakeSchedulingHarness();
        const { subscribeHomeAccountChange } = await import('./runtime/orchestration/homeAccountChange');
        const { getActiveServerSnapshot, upsertAndActivateServer } = await import('./domains/server/serverRuntime');
        const sourceServerId = String(getActiveServerSnapshot().serverId ?? '').trim();

        let releaseChanges!: () => void;
        const changesReleased = new Promise<void>((resolve) => {
            releaseChanges = resolve;
        });
        let markChangesStarted!: () => void;
        const changesStarted = new Promise<void>((resolve) => {
            markChangesStarted = resolve;
        });
        changesResponse.mockImplementationOnce(async () => {
            markChangesStarted();
            await changesReleased;
            return {
                status: 'ok' as const,
                changes: [{
                    cursor: 1,
                    kind: 'account' as const,
                    entityId: 'self',
                    changedAt: 1,
                    hint: null,
                }],
                nextCursor: '1',
            };
        });

        const observedWakes: Array<{
            serverId: string;
            entityIds?: readonly string[];
            sessionListQueryAffects?: boolean | 'structural';
        }> = [];
        const dispose = subscribeHomeAccountChange((event) => observedWakes.push(event));
        const catchUp = harness.resumeViaChanges({ accountId: ACCOUNT_ID, waitController: new AbortController() });
        try {
            await changesStarted;
            const focusedServer = await upsertAndActivateServer({
                serverUrl: 'http://localhost:53289',
                scope: 'tab',
            });
            expect(focusedServer.id).not.toBe(sourceServerId);
            releaseChanges();

            await expect(catchUp).resolves.toMatchObject({ status: 'ok' });
            expect(observedWakes).toMatchObject([{
                serverId: sourceServerId,
                entityIds: ['self'],
                changeKinds: ['account'],
                // An unqualified self change can alter credential/Account currentness.
                sessionListQueryAffects: true,
            }]);
        } finally {
            releaseChanges();
            dispose();
            harness.disconnectServer();
        }
    });

    it('keeps an AccountChange refresh on the applied Home while another Home is staged', async () => {
        const harness = await prepareAccountChangeWakeSchedulingHarness();
        const { subscribeHomeAccountChange } = await import('./runtime/orchestration/homeAccountChange');
        const { getActiveServerSnapshot, upsertAndActivateServer } = await import('./domains/server/serverRuntime');
        const { getActiveServerAccountScope } = await import('./domains/scope/activeServerAccountScope');
        const appliedSnapshot = getActiveServerSnapshot();
        const appliedServerId = String(appliedSnapshot.serverId ?? '').trim();
        changesResponse.mockResolvedValueOnce({
            status: 'ok' as const,
            changes: [{
                cursor: 1,
                kind: 'account' as const,
                entityId: 'self',
                changedAt: 1,
                hint: null,
            }],
            nextCursor: '1',
        });

        await upsertAndActivateServer({
            serverUrl: 'http://localhost:53289',
            scope: 'device',
        });
        const stagedSnapshot = getActiveServerSnapshot();
        expect(stagedSnapshot.serverId).not.toBe(appliedServerId);
        // Selecting a Home cannot grant its Account an applied runtime lifetime.
        expect(getActiveServerAccountScope()).toEqual({ serverId: appliedServerId, accountId: ACCOUNT_ID });

        const observedWakes: Array<{ serverId: string }> = [];
        const dispose = subscribeHomeAccountChange((event) => observedWakes.push(event));
        await expect(harness.resumeViaChanges({ accountId: ACCOUNT_ID, waitController: new AbortController() })).resolves.toMatchObject({
            status: 'ok',
        });

        expect(changesResponse).toHaveBeenCalledOnce();
        expect(observedWakes).toEqual([expect.objectContaining({ serverId: appliedServerId })]);
        dispose();
        harness.disconnectServer();
    });

    it.each([{ mode: 'plain', retained: false }, { mode: 'plain', retained: true }, { mode: 'e2ee', retained: true }] as const)(
        'refreshes a visible Home title from an omitted metadata push ($mode, retained Session: $retained)', async ({ mode, retained }) => {
        const sessionId = 'renamed-home-row';
        const { Encryption } = await import('./encryption/encryption');
        const { encodeBase64 } = await import('@/encryption/base64');
        const { createLegacyAccountEncryptionCurrentnessFixture } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
        const { sealSessionOwnerMetadataEnvelopeV1 } = await import('@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1');
        const { SessionCurrentProjectionRecordV1Schema } = await import('@happier-dev/protocol/sessions/listing/response');
        const { createSessionDisplayCrypto } = await import('./encryption/sessionDisplayCrypto');
        const secret = new Uint8Array(32).fill(61);
        const key = new Uint8Array(32).fill(71);
        const credentials = mode === 'e2ee'
            ? { token: createAccountTokenForTests(ACCOUNT_ID), secret: encodeBase64(secret) }
            : { token: ACCOUNT_TOKEN };
        const currentness = createLegacyAccountEncryptionCurrentnessFixture({ secret });
        const author = await Encryption.create(secret);
        await author.initializeSessions(new Map([[sessionId, key]]));
        const cipher = author.getSessionEncryption(sessionId)!;
        const dataEncryptionKey = encodeBase64(await author.encryptEncryptionKey(key, { suite: 'legacy', purpose: 'session' }));
        const displayCrypto = createSessionDisplayCrypto({ accountOwnerContent: createPredecessorSessionOwnerWriteContentFixture(mode, credentials), sessionMode: mode, accountMode: mode, credentials, sessionEncryption: cipher });
        const buildRow = async (version: number, title: string) => {
            const plain = createPlainSessionWithDisplayRecordFixture({ id: sessionId, metadataVersion: version,
                metadata: { path: '/rename', host: 'home', summary: { text: title, updatedAt: version } } });
            if (mode === 'plain') return plain;
            if (plain.ownerMetadata?.t !== 'plain' || plain.displayProjectionV1?.shared.t !== 'plain'
                || plain.displayProjectionV1.owner?.t !== 'plain') throw new Error('Expected plain fixture envelopes');
            return SessionCurrentProjectionRecordV1Schema.parse({ ...plain, encryptionMode: mode,
                metadata: await cipher.encryptRaw(JSON.parse(plain.metadata!)),
                agentState: plain.agentState ? await cipher.encryptRaw(JSON.parse(plain.agentState)) : null,
                ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: { type: 'legacy', secret },
                    ownerMetadata: plain.ownerMetadata.v, randomBytes: length => new Uint8Array(length).fill(73) }),
                dataEncryptionKey,
                displayProjectionV1: { ...plain.displayProjectionV1,
                    shared: await displayCrypto.encodeSharedDisplay(plain.displayProjectionV1.shared.v.display),
                    owner: displayCrypto.encodeOwnerDisplay(plain.displayProjectionV1.owner.v.display) },
            });
        };
        let row = await buildRow(1, 'Before rename');
        const requests: string[] = [];
        domainHttp.mockImplementation(async ({ url }) => new URL(url).pathname === `/v2/sessions/${sessionId}`
            ? jsonResponse({ session: row, observationCursor: row.metadataVersion === 1 ? 0 : 9 }) : Response.json({}, { status: 404 }));
        await restoreTestAccount({ credentials, accountMode: mode, physicalRequest: (url) => {
            const path = new URL(url).pathname;
            requests.push(path);
            return mode === 'e2ee' && path === '/v1/account/encryption/currentness' ? Promise.resolve(jsonResponse(currentness)) : undefined;
        } });
        const runtime = syncRuntime;
        if (!runtime || !account) throw new Error('Expected restored Account');
        const { storage } = await import('./domains/state/storage');
        const { retainVisibleSessionListSurfaces } = await import('./domains/session/sessionSurfaceVisibility');
        const { getSessionName } = await import('@/utils/sessions/sessionUtils');
        const serverId = account.serverId;
        await (runtime as unknown as {
            refreshSessionListRowProjection(serverId: string, sessionId: string): Promise<void>;
        }).refreshSessionListRowProjection(serverId, sessionId);
        const homeRow = () => storage.getState().sessionListRowsByServerId[serverId]![sessionId]!;
        expect(storage.getState().sessions[sessionId]).toBeUndefined();
        if (retained) {
            const { registerSessionRealtimeTranscriptConsumer } = await import('@/sync/runtime/sessionRealtimeTranscriptConsumers');
            const releaseViewer = registerSessionRealtimeTranscriptConsumer(sessionId, serverId);
            try {
                await runtime.ensureSessionVisibleForMessageRoute(sessionId, { serverId,
                    hydrateMessages: false, includeTurnsProjection: false });
                expect(storage.getState().sessions[sessionId]?.metadataVersion).toBe(1);
            } finally { releaseViewer(); }
        }
        expect(getSessionName(homeRow())).toBe('Before rename');
        const release = retainVisibleSessionListSurfaces([{ serverId, sessionId }]);
        const { useSessionListRowRenderablesForItems } = await import('./store/hooks');
        const items = [{ type: 'session' as const, serverId, sessionId }];
        const hook = await renderHook(() => useSessionListRowRenderablesForItems(items));
        const renderedRow = () => [...hook.getCurrent().values()][0]!;
        expect(getSessionName(renderedRow())).toBe('Before rename');
        const { subscribeHomeAccountChange } = await import('./runtime/orchestration/homeAccountChange');
        const { sessionRuntimeObservations } = await import('./domains/session/sessionRuntimeObservation');
        const wakes: unknown[] = [];
        const unsubscribe = subscribeHomeAccountChange(event => wakes.push(event));
        const wakeRuntime = runtime as unknown as SyncAccountChangeWakeSchedulingHarness;
        const durableCursor = wakeRuntime.changesCursor;
        try {
            const socket = await waitForHomeGovernance(() => {
                const receiver = sockets.findLast(candidate => typeof candidate.auth === 'object'
                    && candidate.auth.clientPurpose === 'sync' && candidate.listenersAny().length > 0);
                if (!receiver) throw new Error('Expected a Sync socket ready to receive the metadata push');
                return receiver;
            });
            requests.length = 0;
            row = await buildRow(2, 'After rename');
            await act(async () => {
                for (const listener of socket.listenersAny()) listener('update', { id: 'rename-hint', seq: 9, createdAt: 9,
                    body: { t: 'update-session', id: sessionId, metadataLayoutVersion: 1,
                        metadataDocument: 'omitted', metadataVersion: 2 } });
                await waitForHomeGovernance(() => expect(sessionRuntimeObservations.read({ serverId, sessionId })?.serverObservationCursor).toBe(9));
                await wakeRuntime.handleUpdate({ ...accountChangeWake('covered-rename'), body: { t: 'account-change',
                    changeKinds: ['session'], entityIds: [sessionId], sessionSystemRecords: [] } });
                await waitForHomeGovernance(() => expect(getSessionName(homeRow())).toBe('After rename'));
            });
            expect(wakes).toEqual([]);
            expect(wakeRuntime.changesCursor).toBe(durableCursor);
            await waitForHomeGovernance(() => expect(getSessionName(renderedRow())).toBe('After rename'));
            expect(storage.getState().sessions[sessionId]?.metadataVersion).toBe(retained ? 2 : undefined);
            expect(requests.filter(path => path === '/v2/sessions/read-batch')).toHaveLength(1);
            expect(requests).not.toContain('/v2/changes');
            expect(requests).not.toContain('/v2/sessions');
        } finally { unsubscribe(); release(); await hook.unmount(); }
    });
});
