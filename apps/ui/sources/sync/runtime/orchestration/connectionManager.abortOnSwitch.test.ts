import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAccountEncryptionCurrentnessFixtureForCredentials, createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createDesktopSecureStorageBoundary } from '@/dev/testkit/mocks/desktopSecureStorage';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { seedPersistedHomeProfilesForTests } from '@/dev/testkit/fixtures/persistedHomeProfiles';
import tweetnacl from 'tweetnacl';
import { createAccountScopedCryptoMaterialSnapshotV1 } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1, ProjectAccountRowListResponseV1Schema } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { encodeBase64 } from '@/encryption/base64';

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

// Observe cold startup before loading Sync or a Home harness. Prepare the real
// graph during collection, like static imports, so transform cost is not part
// of a connection-lifecycle test's setup hook.
async function observeColdStartup() {
    const connection = await import('./connectionManager');
    const { installWebLockManagerMock } = await import('@/auth/storage/tokenStorage.web.testHelpers');
    const locks = installWebLockManagerMock();
    const { upsertServerProfile, setActiveServerId, removeServerProfile } = await import('@/sync/domains/server/serverProfiles');
    const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
    const home = await upsertServerProfile({ name: 'Restored Home', serverUrl: 'https://restored.example.test' });
    try {
        await setActiveServerId(home.id);
        const selected = getActiveServerSnapshot();
        return {
            appliedId: connection.getAppliedActiveServerId(),
            applied: connection.getAppliedActiveServerSnapshot(),
            expected: { serverId: home.id, serverUrl: home.serverUrl, generation: selected.generation },
        };
    } finally {
        await removeServerProfile(home.id);
        locks.restore();
    }
}
const startup = await observeColdStartup();
const { installDisconnectedServerSocketBoundary, configureConnectedServerSocketBoundary } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { createHomeGovernanceHarness } = await import('@/dev/testkit/harness/homeGovernanceHarness');
const homes = createHomeGovernanceHarness();
const connection = await import('./connectionManager');
const runtime = await import('@/sync/domains/server/serverRuntime');
const scope = await import('@/sync/domains/scope/activeServerAccountScope');

describe('applied active Home snapshot', () => {
    it('resolves the applied Home when it is first read, not when the module is imported', () => {
        expect(startup.appliedId).toBe(startup.expected.serverId);
        expect(startup.applied).toEqual(startup.expected);
    });
});

describe('switchConnectionToActiveServer', () => {
    const releases = new Set<() => void>();
    const subscriptions = new Set<() => void>();
    let browser: Awaited<ReturnType<typeof installBrowserRuntimeForTests>> | undefined;

    beforeEach(async () => {
        // Desktop secure custody is asynchronous even for already-cached
        // credentials; hold its real storage port to exercise the read race.
        vi.stubGlobal('__TAURI_INTERNALS__', createDesktopSecureStorageBoundary());
        await homes.reset();
    });

    afterEach(async () => {
        for (const release of releases) release();
        releases.clear();
        for (const unsubscribe of subscriptions) unsubscribe();
        subscriptions.clear();
        await connection.disconnectActiveServerConnection();
        const { resetServerReachabilitySupervisors } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
        await resetServerReachabilitySupervisors();
        await homes.reset();
        browser?.restore();
        browser = undefined;
        vi.restoreAllMocks();
    });

    async function addHome(name: string, accountId: string | null = `account-${name}`) {
        const serverUrl = `https://${name}.example.test`;
        const serverId = await homes.addHome({ name, serverUrl, accountId, active: false });
        const { createAccountTokenForTests } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        return { serverId, serverUrl, accountId, credentials: accountId ? { token: createAccountTokenForTests(accountId) } : null };
    }

    async function selectHome(home: Awaited<ReturnType<typeof addHome>>) {
        await runtime.setActiveServer({ serverId: home.serverId });
        return runtime.getActiveServerSnapshot();
    }

    async function restoreHome(home: Omit<Awaited<ReturnType<typeof addHome>>, 'credentials'> & {
        credentials: import('@/auth/storage/authCredentials').AuthCredentials | null;
    }) {
        if (!home.credentials) throw new Error('A restored Home needs a signed-in Account');
        await selectHome(home);
        await connection.restoreConnectionToActiveServer(home.credentials);
    }

    it('settles without Account authority or Home requests before Home setup and after removing a signed-out Home', async () => {
        await seedPersistedHomeProfilesForTests({ profiles: [], activeServerId: '' });
        expect(runtime.getActiveServerSnapshot()).toMatchObject({ serverId: '', serverUrl: '' });
        expect(await connection.switchConnectionToActiveServer()).toBeNull();
        expect(scope.getActiveServerAccountScope()).toBeNull();
        expect(homes.requests).toHaveLength(0);

        const signedOut = await addHome('signed-out-first-run', null);
        await selectHome(signedOut);
        expect(await connection.switchConnectionToActiveServer()).toBeNull();
        expect(connection.getAppliedActiveServerId()).toBe(signedOut.serverId);
        expect(scope.getActiveServerAccountScope()).toBeNull();
        expect(homes.requests).toHaveLength(0);

        const { removeServerProfile } = await import('@/sync/domains/server/serverProfiles');
        await removeServerProfile(signedOut.serverId);
        expect(runtime.getActiveServerSnapshot()).toMatchObject({ serverId: '', serverUrl: '' });
        expect(await connection.switchConnectionToActiveServer()).toBeNull();
        expect(connection.getAppliedActiveServerId()).toBe('');
        expect(scope.getActiveServerAccountScope()).toBeNull();
        expect(homes.requests).toHaveLength(0);
    });

    async function holdDeviceRead(matches: (key: string) => boolean) {
        const deviceStorage = await import('@/auth/storage/deviceLocalStorage');
        const read = deviceStorage.readDeviceLocalStorageString;
        const started = createDeferred<void>();
        const released = createDeferred<void>();
        let held = false;
        // Device-local storage is an external persistence port. The credential,
        // settings-key, Account and Sync owners above it all remain real.
        vi.spyOn(deviceStorage, 'readDeviceLocalStorageString').mockImplementation(async (key) => {
            if (matches(key)) {
                if (!held) {
                    held = true;
                    started.resolve();
                }
                // A bootstrap read can reach the same port first. Keep every
                // matching read held so it cannot let the operation under test
                // bypass the boundary before selection changes.
                await released.promise;
            }
            return await read(key);
        });
        const release = () => released.resolve();
        releases.add(release);
        return { started: started.promise, release };
    }

    it('uses server-scoped credentials for the active server when switching sync server', async () => {
        const homeA = await addHome('a');
        await addHome('b');
        const selected = await selectHome(homeA);
        const result = await connection.switchConnectionToActiveServer();
        expect(result).toEqual(homeA.credentials);
        expect(scope.getActiveServerAccountScope()).toEqual({ serverId: homeA.serverId, accountId: homeA.accountId });
        expect(connection.getAppliedActiveServerSnapshot()).toEqual(expect.objectContaining({
            serverId: homeA.serverId, serverUrl: homeA.serverUrl, generation: selected.generation,
        }));
        homes.answer(homeA.serverId, '/v1/scoped-probe', { body: { ok: true } });
        const { serverFetch } = await import('@/sync/http/client');
        await serverFetch('/v1/scoped-probe', undefined, { retry: 'none' });
        expect(homes.requestsFor('/v1/scoped-probe')).toEqual([
            expect.objectContaining({ serverId: homeA.serverId, token: homeA.credentials?.token }),
        ]);
    });

    async function addHomeWithFailedAdmission(name: string) {
        const { createAccountTokenForTests } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        const serverUrl = `https://${name}.example.test`;
        const accountId = `account-${name}`;
        const credentials = { token: createAccountTokenForTests(accountId), secret: encodeBase64(new Uint8Array(32).fill(7)) };
        const serverId = await homes.addHome({ name, serverUrl, accountId, credentials, active: false });
        homes.answer(serverId, '/v1/account/encryption/currentness', { dispatchThenFail: true });
        homes.answer(serverId, '/v1/auth/ping', { dispatchThenFail: true });
        return { serverId, serverUrl, accountId, credentials };
    }

    /** What an earlier visit saved on this device: the Account view shown before the Home answers. */
    async function saveAccountView(home: Readonly<{ serverId: string; accountId: string }>) {
        const { saveAccountProfile } = await import('@/sync/domains/state/accountProfilePersistence');
        const { saveAccountSettings } = await import('@/sync/domains/state/accountSettingsPersistence');
        const { profileDefaults } = await import('@/sync/domains/profiles/profile');
        const { settingsParse } = await import('@/sync/domains/settings/settings');
        saveAccountProfile(home, { ...profileDefaults, id: home.accountId });
        saveAccountSettings(home, settingsParse({}), 1);
    }

    it('reaches Account currentness on cold restore with a stored data-key refresh credential', async () => {
        const { createAccountTokenForTests } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        const accountId = 'refreshable-account';
        const serverUrl = 'https://refreshable-material.example.test';
        const credentials = {
            token: createAccountTokenForTests(accountId),
            refreshCredential: 'hpr1.sign-in.test-secret',
            encryption: { publicKey: 'public', machineKey: 'machine' },
            custody: 'historical' as const,
        };
        const serverId = await homes.addHome({ name: 'Refreshable Home', serverUrl, accountId, credentials, active: false });
        await restoreHome({ serverId, serverUrl, accountId, credentials });
        expect(homes.requestsFor('/v1/account/encryption/currentness')).toContainEqual(
            expect.objectContaining({ serverId }),
        );
        expect(connection.isAppliedActiveServerRuntimeAvailable()).toBe(true);
    });

    it('admits a data-key Home and its Retry while optional bootstrap is pending, then keeps the renewed connection', async () => {
        const { TokenStorage, subscribeHomeCredentialMutations } = await import('@/auth/storage/tokenStorage');
        const accountId = 'bootstrap-account';
        const serverUrl = 'https://pending-refresh.example.test';
        const token = (jti: string, sub = accountId) => `e30.${Buffer.from(JSON.stringify({
            sub, sid: 'bootstrap-sign-in', jti, tokenEpoch: 0,
            exp: Math.floor(Date.now() / 1000) + 3600,
            provenance: { v: 1, kind: 'account', authority: 'present_user' },
        })).toString('base64url')}.signature`;
        const credentials = {
            token: token('original'),
            encryption: { publicKey: 'public', machineKey: 'machine' },
            custody: 'historical' as const,
        };
        const renewed = { token: token('rotated'), refreshCredential: 'hpr1.sign-in.test-secret' };
        const serverId = await homes.addHome({
            name: 'Pending refresh', serverUrl, accountId, credentials, active: false,
        });
        await selectHome({ serverId, serverUrl, accountId, credentials });
        const bootstrapStarted = createDeferred<void>();
        const releaseBootstrap = createDeferred<void>();
        const rotation = createDeferred<boolean>();
        const replacement = { ...credentials, token: token('replacement', 'replacement-account') };
        const accountDeparture = createDeferred<boolean>();
        subscriptions.add(subscribeHomeCredentialMutations(event => {
            if (event.serverId !== serverId || event.kind !== 'credentials_set') return;
            if (event.credentials?.token === renewed.token) {
                rotation.resolve(connection.retireAppliedActiveServerCredentialAuthorityIfChanged(event));
            }
            if (event.credentials?.token === replacement.token) {
                accountDeparture.resolve(connection.retireAppliedActiveServerCredentialAuthorityIfChanged(event));
            }
        }));
        releases.add(() => releaseBootstrap.resolve());
        homes.answer(serverId, '/v1/auth/refresh/bootstrap', {
            select: async () => {
                bootstrapStarted.resolve();
                await releaseBootstrap.promise;
                return { body: renewed };
            },
        });

        const available = createDeferred<void>();
        subscriptions.add(connection.subscribeAppliedActiveServerRuntimeAvailability(isAvailable => {
            if (isAvailable) available.resolve();
        }));
        const applied = connection.switchConnectionToActiveServer();
        const outcome = await Promise.race([
            available.promise.then(() => 'applied'),
            bootstrapStarted.promise.then(() => 'waiting for bootstrap'),
            applied.then(() => 'settled without admission'),
        ]);
        expect(outcome).toBe('applied');
        await bootstrapStarted.promise;
        await expect(applied).resolves.toEqual(credentials);
        await expect(connection.retryActiveServerConnection()).resolves.toBeUndefined();
        releaseBootstrap.resolve();
        await expect(rotation.promise).resolves.toBe(false);
        expect(await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId })).toMatchObject(renewed);
        expect(homes.requestsFor('/v1/auth/refresh/bootstrap').filter(request => request.serverId === serverId)).toHaveLength(1);
        expect(connection.isAppliedActiveServerRuntimeAvailable()).toBe(true);

        expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId }, replacement)).toBe(true);
        await expect(accountDeparture.promise).resolves.toBe(true);
        expect(connection.isAppliedActiveServerRuntimeAvailable()).toBe(false);
    });

    it('shares one Home bootstrap when equal cold restores and the mounted Account reader overlap', async () => {
        const home = await addHome('concurrent-personal-home');
        if (!home.credentials) throw new Error('The Home needs a signed-in Account');
        const readStarted = createDeferred<void>();
        const releaseRead = createDeferred<void>();
        releases.add(() => releaseRead.resolve());
        const currentnessPath = '/v1/account/encryption/currentness';
        homes.answer(home.serverId, currentnessPath, {
            select: async () => {
                readStarted.resolve();
                await releaseRead.promise;
                return { body: createPlainAccountEncryptionCurrentnessFixture() };
            },
        });
        homes.answer(home.serverId, '/v1/machines', { body: [] });

        await selectHome(home);
        const first = connection.restoreConnectionToActiveServer(home.credentials);
        await readStarted.promise;
        const second = connection.restoreConnectionToActiveServer({ ...home.credentials });
        const mounted = connection.switchConnectionToActiveServer();
        const outcomes = Promise.allSettled([first, second, mounted]);
        await flushHookEffects();
        // Concurrent readers share the one read that is in flight.
        expect(homes.requestsFor(currentnessPath)).toHaveLength(1);
        releaseRead.resolve();

        const endpoints = [
            currentnessPath, '/v1/features/authenticated', '/v2/cursor',
            '/v1/account/profile?includeDeploymentArrival=1&includeRepairCandidates=1',
            '/v2/account/settings', '/v1/machines?includeRevoked=true&revokedProjection=compact&daemonStateScope=active',
        ];
        await outcomes;
        await vi.waitFor(() => {
            const paths = homes.requests
                .filter(request => request.serverId === home.serverId && request.method === 'GET')
                .map(request => request.path);
            const counts = endpoints.map(endpoint => paths.filter(path => path === endpoint).length);
            // Disconnected bootstrap: one currentness read per later consumer (settings, syncEngine.ts:11831, :11710), each after
            // the previous settled, so 3; every other step is 1.
            expect(counts, paths.join(', ')).toEqual([3, 1, 1, 1, 1, 1]);
        });
        expect((await outcomes).map(outcome => outcome.status)).toEqual(['fulfilled', 'fulfilled', 'fulfilled']);
    });

    // Disconnected socket: the cold-read discovery wait applies, so nothing is read until discovery resolves; then one currentness
    // read per consumer (settings, syncEngine.ts:11831, :11710) = [3,1,1,1].
    // Connected socket: the Home was admitted on that socket, so the discovery wait does not apply and step 0 makes one currentness
    // read. COLD-HOME's identity check gates signed requests before a carrier exists; it does not apply to a connected socket.
    it.each([
        ['revision update', 'disconnected', [0, 0, 0, 0], [3, 1, 1, 1]],
        ['first adoption', 'disconnected', [0, 0, 0, 0], [3, 1, 1, 1]],
        ['revision update', 'connected', [1, 1, 1, 1], [1, 1, 1, 1]],
        ['first adoption', 'connected', [1, 1, 1, 1], [1, 1, 1, 1]],
    ] as const)(
        'defers cold Account reads until authenticated feature discovery resolves a descriptor %s (%s socket)',
        async (scenario, socket, beforeDiscovery, afterBootstrap) => {
            installDisconnectedServerSocketBoundary(socket === 'connected' ? configureConnectedServerSocketBoundary : undefined);
            releases.add(() => { installDisconnectedServerSocketBoundary(); });
            const home = await addHome(scenario === 'first adoption' ? 'cold-first-descriptor' : 'cold-descriptor-home');
            if (!home.credentials) throw new Error('The Home needs a signed-in Account');
            const { adoptHomeProfile, getServerProfileById, setServerProfileIdentityForUrl } = await import('@/sync/domains/server/serverProfiles');
            const descriptor = {
                v: 1 as const, homeServerIdentityId: scenario === 'first adoption' ? 'srv_cold_first_descriptor' : 'srv_cold_descriptor_home',
                canonicalServerUrl: home.serverUrl, revision: 1,
                endpoints: [{ kind: 'https' as const, url: home.serverUrl }],
            };
            if (scenario === 'revision update') {
                await adoptHomeProfile({ source: 'manual', descriptorAuthority: 'current_connection_observation', descriptor });
            } else {
                const identified = await setServerProfileIdentityForUrl(home.serverUrl, descriptor.homeServerIdentityId);
                expect(identified?.serverIdentityId).toBe(descriptor.homeServerIdentityId);
                expect(identified?.homeConnectionDescriptor).toBeUndefined();
            }
            const features = createRootLayoutFeaturesResponse({
                capabilities: { serverIdentity: { serverIdentityId: descriptor.homeServerIdentityId } },
            });
            homes.answer(home.serverId, '/v1/features', { body: features });
            let discoveryEntered = false;
            const releaseFeatures = createDeferred<void>();
            releases.add(() => releaseFeatures.resolve());
            homes.answer(home.serverId, '/v1/features/authenticated', {
                select: async () => {
                    discoveryEntered = true;
                    await releaseFeatures.promise;
                    return { body: { ...features, homeConnectionDescriptor: { ...descriptor, revision: scenario === 'first adoption' ? 1 : 2 } } };
                },
            });
            homes.answer(home.serverId, '/v1/machines', { body: [] });

            await selectHome(home);
            const restore = connection.restoreConnectionToActiveServer(home.credentials);
            const outcome = restore.then(() => 'restored', () => 'failed');
            try {
                const bootPaths = ['/v1/account/encryption/currentness', '/v2/cursor',
                    '/v1/account/profile?includeDeploymentArrival=1&includeRepairCandidates=1', '/v2/account/settings'];
                const counts = () => bootPaths.map(path => homes.requests.filter(request => request.path === path).length);
                await vi.waitFor(() => expect(discoveryEntered || counts().some(Boolean)).toBe(true));
                await flushHookEffects();
                expect(counts()).toEqual(beforeDiscovery);
                releaseFeatures.resolve();
                await expect(outcome).resolves.toBe('restored');
                if (socket === 'disconnected') {
                    expect(getServerProfileById(home.serverId)?.homeConnectionDescriptor?.revision).toBe(scenario === 'first adoption' ? 1 : 2);
                }
                await expect(connection.switchConnectionToActiveServer()).resolves.toEqual(home.credentials);
                await vi.waitFor(() => expect(counts()).toEqual(afterBootstrap));
                await flushHookEffects();
                expect(counts()).toEqual(afterBootstrap);
            } finally {
                releaseFeatures.resolve();
                await outcome;
            }
        },
    );

    it('settles both concurrent cold restores when the only currentness request fails', async () => {
        const home = await addHomeWithFailedAdmission('concurrent-failed-personal-home');
        const readStarted = createDeferred<void>();
        const releaseRead = createDeferred<void>();
        releases.add(() => releaseRead.resolve());
        const currentnessPath = '/v1/account/encryption/currentness';
        homes.answer(home.serverId, currentnessPath, {
            select: async () => {
                readStarted.resolve();
                await releaseRead.promise;
                return { dispatchThenFail: true };
            },
        });

        await selectHome(home);
        const first = connection.restoreConnectionToActiveServer(home.credentials);
        await readStarted.promise;
        const second = connection.restoreConnectionToActiveServer({ ...home.credentials });
        const outcomes = Promise.allSettled([first, second]);
        await flushHookEffects();
        releaseRead.resolve();

        expect({
            requests: homes.requestsFor(currentnessPath).length,
            rejected: (await outcomes).filter(outcome => outcome.status === 'rejected').length,
            applied: connection.isAppliedActiveServerRuntimeAvailable(),
        }).toEqual({ requests: 1, rejected: 2, applied: false });
    });

    it('keeps failed cold-restore recovery credentials with their own Home after a switch', async () => {
        const homeA = await addHomeWithFailedAdmission('cold-restore-original');
        const homeB = await addHomeWithFailedAdmission('cold-restore-selected');
        const readStarted = createDeferred<void>();
        const finishRead = createDeferred<void>();
        releases.add(() => finishRead.resolve());
        homes.answer(homeA.serverId, '/v1/account/encryption/currentness', {
            select: async () => {
                readStarted.resolve();
                await finishRead.promise;
                return { dispatchThenFail: true };
            },
        });

        await selectHome(homeA);
        const restore = connection.restoreConnectionToActiveServer(homeA.credentials);
        await readStarted.promise;
        await selectHome(homeB);
        const apply = connection.switchConnectionToActiveServer();
        finishRead.resolve();
        await Promise.all([expect(restore).rejects.toThrow(), expect(apply).rejects.toThrow('Failed to fetch')]);

        // B's own failed apply still starts recovery with B's credentials.
        await vi.waitFor(() => expect(homes.requestsFor('/v1/auth/ping')).toContainEqual(
            expect.objectContaining({ serverUrl: homeB.serverUrl, token: homeB.credentials.token }),
        ));
        expect(homes.requests.filter(request => request.serverUrl === homeB.serverUrl
            && request.token === homeA.credentials.token)).toEqual([]);
    });

    it('retires the original restore even when the same Home and credential are selected again', async () => {
        const homeA = await addHomeWithFailedAdmission('cold-generation-original');
        const homeB = await addHomeWithFailedAdmission('cold-generation-intervening');
        const readStarted = createDeferred<void>();
        const finishRead = createDeferred<void>();
        releases.add(() => finishRead.resolve());
        homes.answer(homeA.serverId, '/v1/account/encryption/currentness', {
            select: async () => {
                readStarted.resolve();
                await finishRead.promise;
                return { dispatchThenFail: true };
            },
        });

        const original = await selectHome(homeA);
        const restore = connection.restoreConnectionToActiveServer(homeA.credentials);
        await readStarted.promise;
        const joined = connection.restoreConnectionToActiveServer({ ...homeA.credentials });
        const cancelled = Promise.allSettled([restore, joined]);
        await selectHome(homeB);
        const fresh = await selectHome(homeA);
        expect(fresh.generation).not.toBe(original.generation);
        finishRead.resolve();
        expect((await cancelled).map(outcome => outcome.status)).toEqual(['rejected', 'rejected']);
        expect(homes.requestsFor('/v1/account/encryption/currentness')).toHaveLength(1);
        await flushHookEffects();
        const { invalidateAllServerReachabilitySupervisors, peekServerReachabilityState } = await import(
            '@/sync/runtime/connectivity/serverReachabilitySupervisorPool'
        );
        await invalidateAllServerReachabilitySupervisors();

        expect(homes.requestsFor('/v1/auth/ping')).toEqual([]);
        expect(peekServerReachabilityState(homeA.serverUrl, homeA.credentials.token)).toBeNull();

        const { readHomeAdmission } = await import('@/sync/runtime/connectivity/homeAdmissionReadiness');
        expect(readHomeAdmission(fresh)).toBeNull();
        const freshReadStarted = createDeferred<void>();
        const releaseFreshRead = createDeferred<void>();
        releases.add(() => releaseFreshRead.resolve());
        homes.answer(homeA.serverId, '/v1/account/encryption/currentness', {
            select: async () => {
                freshReadStarted.resolve();
                await releaseFreshRead.promise;
                return { dispatchThenFail: true };
            },
        });
        const freshRestore = connection.switchConnectionToActiveServer();
        const freshRejected = expect(freshRestore).rejects.toThrow('Failed to fetch');
        await freshReadStarted.promise;
        expect(readHomeAdmission(fresh)?.verdict.kind).toBe('connecting');
        expect(homes.requestsFor('/v1/auth/ping')).toEqual([]);
        releaseFreshRead.resolve();
        await freshRejected;
        expect(readHomeAdmission(fresh)?.verdict).toEqual({
            kind: 'offline', code: 'server_unreachable', retryable: true,
        });
    });

    it('starts recovery once for the same Home when cold restore fails without a switch', async () => {
        const home = await addHomeWithFailedAdmission('cold-restore-current');

        await expect(restoreHome(home)).rejects.toThrow('Failed to fetch');

        await vi.waitFor(() => expect(homes.requestsFor('/v1/auth/ping')).toEqual([
            expect.objectContaining({ serverUrl: home.serverUrl, token: home.credentials.token }),
        ]));
    });

    it('unlocks the saved Account view when Retry opens a Home whose cold restore failed', async () => {
        const home = await addHomeWithFailedAdmission('saved-view-retry');
        await saveAccountView(home);
        await expect(restoreHome(home)).rejects.toThrow('Failed to fetch');
        // The saved view is what the person sees, with its input held, until the Account is admitted.
        expect(scope.readLocalAccountPresentation()?.profile.id).toBe(home.accountId);

        homes.answer(home.serverId, '/v1/account/encryption/currentness', {
            body: createAccountEncryptionCurrentnessFixtureForCredentials(home.credentials),
        });
        homes.answer(home.serverId, '/v1/auth/ping', { body: { ok: true } });
        await connection.retryActiveServerConnection();

        expect(connection.isAppliedActiveServerRuntimeAvailable()).toBe(true);
        expect(scope.readLocalAccountPresentation()).toBeNull();
    });

    it.each(['cold restore', 'authenticated Retry'] as const)(
        'presents the material refusal during %s when a reachable Home names an Account key the device cannot open',
        async attempt => {
            const home = await addHomeWithFailedAdmission('changed-account-key');
            if (attempt === 'authenticated Retry') {
                await expect(restoreHome(home)).rejects.toThrow('Failed to fetch');
            }
            // The key was replaced on another device, so the Home names a key this device does not hold.
            homes.answer(home.serverId, '/v1/account/encryption/currentness', {
                body: createAccountEncryptionCurrentnessFixtureForCredentials({
                    token: home.credentials.token, secret: encodeBase64(new Uint8Array(32).fill(8)),
                }),
            });
            const opened = attempt === 'authenticated Retry'
                ? connection.retryActiveServerConnection()
                : restoreHome(home);
            await expect(opened).rejects.toMatchObject({ code: 'encryption-material-unavailable' });

            expect(connection.isAppliedActiveServerRuntimeAvailable()).toBe(false);
            const { readHomeAdmission } = await import('@/sync/runtime/connectivity/homeAdmissionReadiness');
            const { resolveHomeAdmissionConnectionSummary } = await import('@/components/navigation/connectionStatus/resolveHomeConnectionSummary');
            const verdict = readHomeAdmission(runtime.getActiveServerSnapshot())?.verdict;
            expect(verdict).toEqual({ kind: 'refused', code: 'encryption-material-unavailable', retryable: false });
            expect(verdict && resolveHomeAdmissionConnectionSummary(verdict)?.action).toBe('none');
        },
    );

    it('keeps the Home’s own refusal on screen when the cold restore then throws', async () => {
        const home = await addHomeWithFailedAdmission('refusal-then-throw');
        homes.answer(home.serverId, '/v1/account/encryption/currentness', { status: 400, body: { error: 'migration-required',
            recipientEnvelopeReadiness: { status: 'unavailable', reason: 'encryption_setup_required' } } });
        await expect(restoreHome(home)).rejects.toThrow();

        const { readHomeAdmission } = await import('@/sync/runtime/connectivity/homeAdmissionReadiness');
        // The generic error never replaces a verdict the Home gave.
        expect(readHomeAdmission(runtime.getActiveServerSnapshot())?.verdict).toMatchObject({
            kind: 'refused', code: 'encryption_setup_required', retryable: false,
        });
    });

    it('never shows one Account’s saved view while another Account’s Home is running', async () => {
        const homeA = await addHomeWithFailedAdmission('saved-view-a');
        const homeB = await addHomeWithFailedAdmission('running-b');
        await saveAccountView(homeA);
        await expect(restoreHome(homeA)).rejects.toThrow('Failed to fetch');
        expect(scope.readLocalAccountPresentation()?.profile.id).toBe(homeA.accountId);

        homes.answer(homeB.serverId, '/v1/account/encryption/currentness', {
            body: createAccountEncryptionCurrentnessFixtureForCredentials(homeB.credentials),
        });
        homes.answer(homeB.serverId, '/v1/auth/ping', { body: { ok: true } });
        await selectHome(homeB);
        expect(scope.readLocalAccountPresentation()).toBeNull();
        await connection.switchConnectionToActiveServer();

        expect(connection.isAppliedActiveServerRuntimeAvailable()).toBe(true);
        expect(runtime.getActiveServerSnapshot().serverId).toBe(homeB.serverId);
        expect(scope.readLocalAccountPresentation()).toBeNull();
    });

    it('ends the held admission read when Retry is pressed again and starts a fresh one', async () => {
        const home = await addHomeWithFailedAdmission('retry-asked-again');
        await expect(restoreHome(home)).rejects.toThrow('Failed to fetch');
        const reads = [createDeferred<AbortSignal | null>(), createDeferred<AbortSignal | null>()];
        let issued = 0;
        const release = createDeferred<void>();
        releases.add(() => release.resolve());
        homes.answer(home.serverId, '/v1/account/encryption/currentness', {
            select: async (_input, request) => {
                reads[issued++]?.resolve(request.signal ?? null);
                await release.promise;
                return { dispatchThenFail: true };
            },
        });

        const first = Promise.allSettled([connection.retryActiveServerConnection()]);
        const held = await reads[0]!.promise;
        const second = Promise.allSettled([connection.retryActiveServerConnection()]);
        // Asking again ends the earlier attempt's own read at once.
        expect(held?.aborted).toBe(true);
        const fresh = await reads[1]!.promise;
        expect(fresh?.aborted).toBe(false);
        release.resolve();
        await Promise.all([first, second]);
    });

    it('sends no recovery bearer after a fail-closed carrier and leaves the visible Retry to re-admit once', async () => {
        const home = await addHome('failed-apply-signal');
        const { adoptHomeProfile } = await import('@/sync/domains/server/serverProfiles');
        await adoptHomeProfile({ source: 'manual', descriptorAuthority: 'current_connection_observation',
            descriptor: { v: 1, homeServerIdentityId: 'srv_failed_apply',
                canonicalServerUrl: home.serverUrl, revision: 1,
                endpoints: [{ kind: 'iroh', endpointId: 'a'.repeat(64) }, { kind: 'https', url: home.serverUrl }] } });
        await selectHome(home);
        let carrierProbes = 0;
        homes.answer(home.serverId, '/v1/features', { select: () => {
            carrierProbes += 1;
            return { body: createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: {
                serverIdentityId: 'srv_wrong_home',
            } } }) };
        } });
        await expect(connection.switchConnectionToActiveServer()).rejects.toThrow('identity-mismatch');

        // The carrier policy selected no address, so recovery signals reach no
        // authenticated probe and admit nothing on their own.
        const reachability = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
        await reachability.invalidateAllServerReachabilitySupervisors();
        await flushHookEffects();
        expect(homes.requestsFor('/v1/auth/ping')).toEqual([]);
        expect(carrierProbes).toBe(1);

        await expect(connection.retryActiveServerConnection()).rejects.toThrow('identity-mismatch');
        await reachability.invalidateAllServerReachabilitySupervisors();
        await flushHookEffects();
        expect(carrierProbes).toBe(2);
        expect(homes.requestsFor('/v1/auth/ping')).toEqual([]);
        expect(connection.isAppliedActiveServerRuntimeAvailable()).toBe(false);
    });

    it.each(['cold launch', 'Home switch', 'reconnect'].flatMap(entry => ['its declared address', 'the address the person kept']
        .flatMap(address => ['the Home', 'another Home', 'nothing readable'].map(answer => ({ entry, address, answer })))))(
    'signs nothing on $entry to an Iroh Home at $address until it answers as that Home ($answer answers)', async ({ entry, address, answer }) => {
        const name = `proof-${entry}-${address === 'the address the person kept' ? 'kept' : 'declared'}-${answer}`.toLowerCase().replaceAll(/[^a-z]+/g, '-');
        const identity = `srv_${name}`;
        if (entry === 'Home switch') await restoreHome(await addHome(`${name}-previous`));
        const home = await addHome(name);
        if (!home.credentials) throw new Error('The Home needs a signed-in Account');
        const origin = address === 'the address the person kept' ? 'http://192.0.2.10:3005' : home.serverUrl;
        const { adoptHomeProfile } = await import('@/sync/domains/server/serverProfiles');
        await adoptHomeProfile({ source: 'manual', descriptorAuthority: 'current_connection_observation',
            descriptor: { v: 1, homeServerIdentityId: identity, canonicalServerUrl: home.serverUrl, revision: 1,
                endpoints: [{ kind: 'iroh', endpointId: 'a'.repeat(64) }, { kind: 'https', url: home.serverUrl }] },
            ...(origin === home.serverUrl ? {} : { addressSelection: { serverIdentityId: identity, enteredUrl: origin,
                canonicalServerUrl: home.serverUrl, useCanonical: false } }) });
        const featuresOf = (serverIdentityId: string) => createRootLayoutFeaturesResponse({
            capabilities: { serverIdentity: { serverIdentityId } } });
        homes.answer(home.serverId, '/v1/features/authenticated', { body: featuresOf(identity) });
        homes.answer(home.serverId, '/v2/cursor', { body: { cursor: 0, changesFloor: 0 } });

        // The network: every request to this Home's addresses, and whether it was signed.
        const signed: string[] = [];
        let unreadable = false;
        let proof: { entered: ReturnType<typeof createDeferred<void>>; release: ReturnType<typeof createDeferred<void>> } | null = null;
        const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
        setRuntimeFetch(async (input, init) => {
            const url = new URL(String(input));
            if (url.origin !== origin && url.origin !== home.serverUrl) return await homes.request(input, init);
            if (new Headers(init?.headers).has('Authorization')) signed.push(`${url.origin}${url.pathname}`);
            if (proof && url.pathname === '/v1/features') {
                proof.entered.resolve();
                await proof.release.promise;
                if (answer === 'nothing readable') return new Response(null, { status: 503 });
            }
            if (unreadable) return new Response(null, { status: 503 });
            if (url.pathname === '/v1/features') {
                return Response.json(featuresOf(proof && answer === 'another Home' ? 'srv_another_home' : identity));
            }
            return await homes.request(`${home.serverUrl}${url.pathname}${url.search}`, init);
        });

        const features = await import('@/sync/api/capabilities/serverFeaturesClient');
        const { fetchAccountEncryptionCurrentness } = await import('@/sync/api/account/apiAccountEncryptionMode');
        const { sync } = await import('@/sync/sync');
        const credentials = home.credentials;
        const readEarly = async () => {
            const cancelCursor = sync.prefetchInitialChangesCursor(credentials);
            await Promise.all([features.getServerFeaturesSnapshot({ force: true }),
                fetchAccountEncryptionCurrentness(credentials).catch(() => null)]);
            await flushHookEffects();
            cancelCursor();
        };
        const connect = async () => {
            if (entry === 'cold launch') return await restoreHome(home);
            if (entry === 'reconnect') return await connection.retryActiveServerConnection();
            await selectHome(home);
            await connection.switchConnectionToActiveServer();
        };
        if (entry === 'reconnect') {
            // The first launch reached nothing that proved the Home.
            unreadable = true;
            await expect(restoreHome(home)).rejects.toThrow();
            expect(signed).toEqual([]);
            unreadable = false;
        }
        proof = { entered: createDeferred<void>(), release: createDeferred<void>() };
        releases.add(() => proof?.release.resolve());

        const connected = connect().then(() => 'connected', () => 'refused');
        await proof.entered.promise;
        await readEarly();
        expect(signed).toEqual([]);
        proof.release.resolve();

        if (answer !== 'the Home') {
            expect(await connected).toBe('refused');
            await readEarly();
            expect(signed).toEqual([]);
            return;
        }
        expect(await connected).toBe('connected');
        await readEarly();
        expect(signed).toEqual(expect.arrayContaining(['/v1/features/authenticated', '/v1/account/encryption/currentness',
            '/v2/cursor'].map(path => `${origin}${path}`)));
        expect(signed.filter(url => !url.startsWith(`${origin}/`))).toEqual([]);
        expect(scope.getActiveServerAccountScope()).toEqual({ serverId: runtime.getActiveServerSnapshot().serverId, accountId: home.accountId });
    });

    it('keeps the proven address of a connected Iroh Home through an outage, so its connection recovers by itself', async () => {
        const home = await addHome('outage-address');
        const identity = 'srv_outage_address';
        const { adoptHomeProfile } = await import('@/sync/domains/server/serverProfiles');
        await adoptHomeProfile({ source: 'manual', descriptorAuthority: 'current_connection_observation',
            descriptor: { v: 1, homeServerIdentityId: identity, canonicalServerUrl: home.serverUrl, revision: 1,
                endpoints: [{ kind: 'iroh', endpointId: 'a'.repeat(64) }, { kind: 'https', url: home.serverUrl }] } });
        let down = false;
        for (const path of ['/v1/features', '/v1/features/authenticated']) {
            homes.answer(home.serverId, path, { select: () => down ? { status: 503, body: {} }
                : { body: createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: identity } } }) } });
        }
        await restoreHome(home);

        down = true;
        await expect(connection.retryActiveServerConnection()).rejects.toThrow();
        expect(runtime.getActiveServerSnapshot().runtimeOrigin).toBe(home.serverUrl);

        down = false;
        const pings = () => homes.requests.filter(request => request.serverUrl === home.serverUrl
            && request.path === '/v1/auth/ping' && request.token !== null).length;
        const before = pings();
        const { invalidateAllServerReachabilitySupervisors } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
        await invalidateAllServerReachabilitySupervisors();
        await vi.waitFor(() => expect(pings()).toBeGreaterThan(before));
    });

    it.each(['an open features read', 'a features read of the Home it leaves', 'a cursor prefetch', 'a currentness read'] as const)(
    'never lends the connection of a newly selected Home to a sign-in of the Home it leaves (%s)', async (pending) => {
        browser = await installBrowserRuntimeForTests({ url: 'https://connection-switch.test' });
        const left = await addHome('left');
        const entered = await addHome('entered');
        if (!left.credentials || !entered.credentials) throw new Error('Both Homes need a signed-in Account');
        const featuresOf = (serverIdentityId: string) => createRootLayoutFeaturesResponse({
            capabilities: { serverIdentity: { serverIdentityId } } });
        homes.answer(left.serverId, '/v1/features/authenticated', { body: featuresOf('srv_left') });
        homes.answer(left.serverId, '/v2/cursor', { body: { cursor: 0, changesFloor: 0 } });
        await selectHome(left);

        // The entered Home is reached through its own carrier, which moves any request it is handed.
        const carried: Array<readonly [string, string | null]> = [];
        const homeCarrier: import('@/sync/runtime/homeCarrier').HomeCarrier = {
            endpointId: 'b'.repeat(64), readObservedPath: () => 'relay',
            request: async (url, init) => {
                carried.push([new URL(url).pathname, new Headers(init.headers).get('Authorization')]);
                return Response.json(featuresOf('srv_entered'));
            },
            createWebSocket: () => { throw new Error('This test opens no socket'); },
        };
        const features = await import('@/sync/api/capabilities/serverFeaturesClient');
        const { fetchAccountEncryptionCurrentness } = await import('@/sync/api/account/apiAccountEncryptionMode');
        const { sync } = await import('@/sync/sync');
        const credentials = left.credentials;
        const readsFeatures = pending.includes('features');
        const gate = readsFeatures ? await holdDeviceRead(key => key.startsWith('auth_credentials')) : null;
        const read: Promise<unknown> = pending === 'an open features read' ? features.getServerFeaturesSnapshot({ force: true })
            : pending === 'a features read of the Home it leaves' ? features.getServerFeaturesSnapshot({ serverId: left.serverId, force: true })
                : pending === 'a currentness read' ? fetchAccountEncryptionCurrentness(credentials).catch(() => null)
                    : Promise.resolve(sync.prefetchInitialChangesCursor(credentials));
        await gate?.started;

        // A real tab selection does not wait for the device-wide mutation lock.
        const selected = runtime.setActiveServer({ serverId: entered.serverId, scope: 'tab' });
        expect(runtime.publishActiveServerRuntimeOrigin({ target: runtime.captureActiveServerRuntimeTarget(),
            leaseId: 'entered-carrier', homeCarrier, carrier: 'iroh' })).toBe(true);
        expect(runtime.getActiveServerSnapshot().serverId).toBe(entered.serverId);
        gate?.release();
        await selected;
        const settled = await read;
        await flushHookEffects();

        expect(carried.filter(([, bearer]) => bearer === `Bearer ${credentials.token}`)).toEqual([]);
        expect(homes.requests.filter(request => request.token !== null && request.token !== credentials.token)).toEqual([]);
        if (!readsFeatures) return;
        expect(homes.requestsFor('/v1/features/authenticated')).toEqual([]);
        expect(features.getCachedServerFeaturesSnapshot({ serverId: left.serverId })).toBeNull();
        // Only the open read follows the focus. Either way the entered Home gets its own signed answer.
        expect(settled).toMatchObject(pending === 'an open features read'
            ? { status: 'ready', serverIdentityId: 'srv_entered' } : { status: 'error', reason: 'network' });
        expect(await features.getServerFeaturesSnapshot()).toMatchObject({ status: 'ready', serverIdentityId: 'srv_entered' });
        expect(carried).toEqual([['/v1/features/authenticated', `Bearer ${entered.credentials.token}`]]);
    });

    it('sends a features read over the prepared address it was given, not over the focused connection', async () => {
        const home = await addHome('prepared');
        if (!home.credentials) throw new Error('The Home needs a signed-in Account');
        homes.answer(home.serverId, '/v1/features/authenticated', { body: createRootLayoutFeaturesResponse() });
        await selectHome(home);
        const carried: string[] = [];
        expect(runtime.publishActiveServerRuntimeOrigin({ target: runtime.captureActiveServerRuntimeTarget(), leaseId: 'focused-carrier',
            carrier: 'iroh', homeCarrier: {
                endpointId: 'b'.repeat(64), readObservedPath: () => 'relay',
                request: async (url) => { carried.push(url); return Response.json(createRootLayoutFeaturesResponse()); },
                createWebSocket: () => { throw new Error('This test opens no socket'); },
            } })).toBe(true);
        const { refreshAuthenticatedServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        expect(await refreshAuthenticatedServerFeaturesSnapshot({ credentials: home.credentials, serverId: home.serverId, force: true,
            scopedTransport: { canonicalServerUrl: home.serverUrl, runtimeOrigin: home.serverUrl, carrier: 'https', release: async () => {} },
        })).toMatchObject({ status: 'ready' });
        expect(carried).toEqual([]);
        expect(homes.requestsFor('/v1/features/authenticated')).toHaveLength(1);
    });

    it('signs nothing more once a connected Iroh Home\'s address answers a reconnect as another Home', async () => {
        const home = await addHome('reassigned-address');
        if (!home.credentials) throw new Error('The Home needs a signed-in Account');
        const identity = 'srv_reassigned_address';
        const { adoptHomeProfile } = await import('@/sync/domains/server/serverProfiles');
        await adoptHomeProfile({ source: 'manual', descriptorAuthority: 'current_connection_observation',
            descriptor: { v: 1, homeServerIdentityId: identity, canonicalServerUrl: home.serverUrl, revision: 1,
                endpoints: [{ kind: 'iroh', endpointId: 'a'.repeat(64) }, { kind: 'https', url: home.serverUrl }] } });
        let answeringIdentity = identity;
        for (const path of ['/v1/features', '/v1/features/authenticated']) {
            homes.answer(home.serverId, path, { select: () => ({ body: createRootLayoutFeaturesResponse({
                capabilities: { serverIdentity: { serverIdentityId: answeringIdentity } } }) }) });
        }
        await restoreHome(home);
        expect(runtime.getActiveServerSnapshot().runtimeOrigin).toBe(home.serverUrl);

        answeringIdentity = 'srv_another_home';
        await expect(connection.retryActiveServerConnection()).rejects.toThrow('identity-mismatch');
        const signed = () => homes.requests.filter(request => request.serverUrl === home.serverUrl && request.token !== null).length;
        const before = signed();
        const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const { fetchAccountEncryptionCurrentness } = await import('@/sync/api/account/apiAccountEncryptionMode');
        const { sync } = await import('@/sync/sync');
        const { invalidateAllServerReachabilitySupervisors } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
        sync.prefetchInitialChangesCursor(home.credentials);
        await getServerFeaturesSnapshot({ force: true });
        await expect(fetchAccountEncryptionCurrentness(home.credentials)).rejects.toThrow();
        await invalidateAllServerReachabilitySupervisors();
        await flushHookEffects();
        expect(signed()).toBe(before);
    });

    it('aborts in-flight server fetches before switching sync server', async () => {
        const homeA = await addHome('a');
        const homeB = await addHome('b');
        await restoreHome(homeA);
        const entered = createDeferred<void>();
        const released = createDeferred<void>();
        releases.add(() => released.resolve());
        let requestSignal: AbortSignal | null | undefined;
        homes.answer(homeA.serverId, '/v1/held-request', {
            select: (_input, request) => {
                requestSignal = request.signal;
                entered.resolve();
                return { body: {}, respondAfter: released.promise };
            },
        });
        const { serverFetch, StaleServerGenerationError } = await import('@/sync/http/client');
        const result = serverFetch('/v1/held-request', undefined, { includeAuth: false, retry: 'none' }).catch(error => error);
        await entered.promise;
        let abortedBeforeSyncApplication = false;
        subscriptions.add(connection.subscribeApplyingActiveServer(serverId => {
            if (serverId === homeB.serverId) abortedBeforeSyncApplication = requestSignal?.aborted === true;
        }));
        await selectHome(homeB);
        await connection.switchConnectionToActiveServer();
        expect(abortedBeforeSyncApplication).toBe(true);
        expect(await result).toBeInstanceOf(StaleServerGenerationError);
        expect(scope.getActiveServerAccountScope()).toEqual({ serverId: homeB.serverId, accountId: homeB.accountId });
    });

    it('applies latest server generation after a switch happens during an in-flight switch', async () => {
        const homeA = await addHome('a');
        const homeB = await addHome('b');
        const originalHome = await addHome('original');
        await restoreHome(originalHome);
        await selectHome(homeA);
        const gate = await holdDeviceRead(key => key.startsWith('device-local-settings-secret-key:v1:'));
        const first = connection.switchConnectionToActiveServer();
        await gate.started;
        const latest = await selectHome(homeB);
        const second = connection.switchConnectionToActiveServer();
        gate.release();
        await expect(first).resolves.toEqual(homeB.credentials);
        await expect(second).resolves.toEqual(homeB.credentials);
        expect(connection.getAppliedActiveServerSnapshot()).toEqual(expect.objectContaining({
            serverId: homeB.serverId, generation: latest.generation,
        }));
        expect(scope.getActiveServerAccountScope()).toEqual({ serverId: homeB.serverId, accountId: homeB.accountId });
    });

    it('does not return stale credentials when a newer Home is requested during the already-applied credential read', async () => {
        browser = await installBrowserRuntimeForTests({ url: 'https://connection-switch.test' });
        const homeA = await addHome('a');
        const homeB = await addHome('b');
        await restoreHome(homeA);
        const applied = connection.getAppliedActiveServerSnapshot();
        expect(connection.getAppliedActiveServerSnapshot()).toEqual(applied);
        expect(connection.isAppliedActiveServerRuntimeAvailable()).toBe(true);
        const gate = await holdDeviceRead(key => key.startsWith('auth_credentials'));
        const alreadyAppliedRead = connection.switchConnectionToActiveServer();
        await Promise.race([gate.started, alreadyAppliedRead.then(() => {
            throw new Error('Credential lookup returned before reaching its platform boundary');
        })]);
        // A real tab selection does not wait for the device-wide mutation lock.
        await runtime.setActiveServer({ serverId: homeB.serverId, scope: 'tab' });
        const latest = runtime.getActiveServerSnapshot();
        expect(latest.serverId).toBe(homeB.serverId);
        const newerRequest = connection.switchConnectionToActiveServer();
        gate.release();
        await expect(alreadyAppliedRead).resolves.toEqual(homeB.credentials);
        await expect(newerRequest).resolves.toEqual(homeB.credentials);
        expect(connection.getAppliedActiveServerSnapshot()).toEqual(expect.objectContaining({
            serverId: homeB.serverId, serverUrl: homeB.serverUrl, generation: latest.generation,
        }));
    });

    it('keeps the bootstrapped connection when explicitly selecting the same Home again', async () => {
        const home = await addHome('a');
        await restoreHome(home);
        const original = connection.getAppliedActiveServerSnapshot();
        const availability: boolean[] = [];
        subscriptions.add(connection.subscribeAppliedActiveServerRuntimeAvailability(available => availability.push(available)));
        const latest = await selectHome(home);
        await connection.switchConnectionToActiveServer();
        expect(availability).toEqual([]);
        expect(connection.getAppliedActiveServerSnapshot()).toEqual(original);
        expect(latest.generation).toBe(original.generation);
    });

    it('republishes the same Home when its singleton transport becomes available again', async () => {
        const home = await addHome('a');
        await restoreHome(home);
        const applied: string[] = [];
        const availability: boolean[] = [];
        subscriptions.add(connection.subscribeAppliedActiveServer(serverId => applied.push(serverId)));
        subscriptions.add(connection.subscribeAppliedActiveServerRuntimeAvailability(available => availability.push(available)));
        await connection.restoreConnectionToActiveServer(home.credentials!);
        expect(connection.isAppliedActiveServerRuntimeAvailable()).toBe(true);
        expect(scope.getActiveServerAccountScope()).toEqual({ serverId: home.serverId, accountId: home.accountId });
        expect(applied).toEqual([]);
        expect(availability).toEqual([false, true]);
    });

    it('keeps the retained Home unavailable after its singleton transport is disconnected', async () => {
        const home = await addHome('a');
        await restoreHome(home);
        const applied = connection.getAppliedActiveServerSnapshot();
        const lifetime = scope.captureActiveServerAccountScopeLifetime();
        expect(lifetime?.isCurrent()).toBe(true);
        await connection.disconnectActiveServerConnection();
        expect(connection.getAppliedActiveServerSnapshot()).toEqual(applied);
        expect(connection.isAppliedActiveServerRuntimeAvailable()).toBe(false);
        expect(scope.getActiveServerAccountScope()).toBeNull();
        expect(lifetime?.isCurrent()).toBe(false);
    });

    it('restores a disconnected Home at the same generation before reusing its applied shortcut', async () => {
        const home = await addHome('a');
        await restoreHome(home);
        const applied = connection.getAppliedActiveServerSnapshot();
        const retired = scope.captureActiveServerAccountScopeLifetime();
        await connection.disconnectActiveServerConnection();
        expect(connection.isAppliedActiveServerRuntimeAvailable()).toBe(false);
        await connection.retryActiveServerConnection();
        expect(connection.getAppliedActiveServerSnapshot()).toEqual(applied);
        expect(connection.isAppliedActiveServerRuntimeAvailable()).toBe(true);
        expect(scope.getActiveServerAccountScope()).toEqual({ serverId: home.serverId, accountId: home.accountId });
        expect(scope.captureActiveServerAccountScopeLifetime()).not.toBe(retired);
        expect(retired?.isCurrent()).toBe(false);
    });

    it('starts Sync with the new credential when the same Home is signed into after a signed-out apply', async () => {
        const home = await addHome('a', null);
        const selected = await selectHome(home);
        await expect(connection.switchConnectionToActiveServer()).resolves.toBeNull();
        expect(scope.getActiveServerAccountScope()).toBeNull();
        await homes.switchAccount(home.serverId, 'account-a');
        const { createAccountTokenForTests } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        const credentials = { token: createAccountTokenForTests('account-a') };
        await expect(connection.switchConnectionToActiveServer()).resolves.toEqual(credentials);
        expect(runtime.getActiveServerSnapshot().generation).toBe(selected.generation);
        expect(scope.getActiveServerAccountScope()).toEqual({ serverId: home.serverId, accountId: 'account-a' });
        const lifetime = scope.captureActiveServerAccountScopeLifetime();
        await expect(connection.switchConnectionToActiveServer()).resolves.toEqual(credentials);
        expect(scope.captureActiveServerAccountScopeLifetime()).toBe(lifetime);
        expect(lifetime?.isCurrent()).toBe(true);
    });

    it('retires Sync when the same Home signs out, and restarts it for the next credential', async () => {
        const home = await addHome('a');
        await restoreHome(home);
        const generation = runtime.getActiveServerSnapshot().generation;
        const retired = scope.captureActiveServerAccountScopeLifetime();
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        expect(await TokenStorage.removeCredentialsForServerUrl(home.serverUrl, { serverId: home.serverId })).toBe(true);
        await expect(connection.switchConnectionToActiveServer()).resolves.toBeNull();
        expect(scope.getActiveServerAccountScope()).toBeNull();
        expect(retired?.isCurrent()).toBe(false);
        await homes.switchAccount(home.serverId, 'account-a2');
        const { createAccountTokenForTests } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        await expect(connection.switchConnectionToActiveServer()).resolves.toEqual({ token: createAccountTokenForTests('account-a2') });
        expect(runtime.getActiveServerSnapshot().generation).toBe(generation);
        expect(scope.getActiveServerAccountScope()).toEqual({ serverId: home.serverId, accountId: 'account-a2' });
    });

    it('publishes only the focused Home whose full Sync application has completed', async () => {
        const homeA = await addHome('a');
        const homeB = await addHome('b');
        const originalHome = await addHome('original');
        await restoreHome(originalHome);
        const retained = connection.getAppliedActiveServerSnapshot();
        await selectHome(homeA);
        const gate = await holdDeviceRead(key => key.startsWith('device-local-settings-secret-key:v1:'));
        const applied: string[] = [];
        const applying: string[] = [];
        subscriptions.add(connection.subscribeAppliedActiveServer(serverId => applied.push(serverId)));
        subscriptions.add(connection.subscribeApplyingActiveServer(serverId => applying.push(serverId)));
        const first = connection.switchConnectionToActiveServer();
        await gate.started;
        const latest = await selectHome(homeB);
        const second = connection.switchConnectionToActiveServer();
        expect(connection.getAppliedActiveServerSnapshot()).toEqual(retained);
        expect(applied).toEqual([]);
        expect(applying).toEqual([homeA.serverId]);
        gate.release();
        await Promise.all([first, second]);
        expect(connection.getAppliedActiveServerSnapshot()).toEqual(expect.objectContaining({ serverId: homeB.serverId, generation: latest.generation }));
        expect(applied).toEqual([homeB.serverId]);
        expect(applying).toEqual([homeA.serverId, homeB.serverId]);
    });

    it('withdraws the singleton transport before the former applied Home is reset for a new target', async () => {
        const homeA = await addHome('a');
        const homeB = await addHome('b');
        await restoreHome(homeA);
        const retained = connection.getAppliedActiveServerSnapshot();
        await selectHome(homeB);
        const gate = await holdDeviceRead(key => key.startsWith('device-local-settings-secret-key:v1:'));
        const pendingSwitch = connection.switchConnectionToActiveServer();
        await gate.started;
        expect(connection.getAppliedActiveServerSnapshot()).toEqual(retained);
        expect(connection.isAppliedActiveServerRuntimeAvailable()).toBe(false);
        const queryRuntime = await import('@/sync/domains/session/listing/sessionListQueryRuntime');
        expect(queryRuntime.isSyncOwnedOrdinarySessionListHome(homeA.serverId)).toBe(false);
        expect(queryRuntime.isSyncOwnedOrdinarySessionListHome(homeB.serverId)).toBe(false);
        const targetSessionRequests = () => homes.requests.filter(request => request.serverId === homeB.serverId
            && request.path.startsWith('/v2/sessions'));
        expect(targetSessionRequests()).toEqual([]);
        // A staged/applying Home is withdrawn from concurrent ownership too;
        // the real query owner reports unavailability rather than borrowing Sync.
        await expect(queryRuntime.fetchSessionListQueryPageForHome(homeB.serverId, {
            source: { kind: 'ordinary', path: '/v2/sessions', allowV1Fallback: false },
            membership: 'ordinary', signal: new AbortController().signal,
        })).rejects.toMatchObject({ code: 'home_unavailable' });
        expect(targetSessionRequests()).toEqual([]);
        gate.release();
        await pendingSwitch;
        expect(connection.getAppliedActiveServerSnapshot()).toEqual(expect.objectContaining({ serverId: homeB.serverId }));
        expect(connection.isAppliedActiveServerRuntimeAvailable()).toBe(true);
    });

    it('reapplies valid E2EE material when the same Account bearer changes its content key', async () => {
        const { createAccountTokenForTests } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        const token = createAccountTokenForTests('account-a');
        const credentialsFor = (seed: number) => {
            const pair = tweetnacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(seed));
            const material = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
                material: { type: 'dataKey', machineKey: pair.secretKey }, dataKeyPublicKey: pair.publicKey });
            return { credentials: { token, encryption: { publicKey: encodeBase64(pair.publicKey), machineKey: encodeBase64(pair.secretKey) } },
                fingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(material.contentPublicKeyFingerprint) };
        };
        const original = credentialsFor(7);
        const refreshed = credentialsFor(8);
        let binding = original;
        const mode = createDeferred<void>();
        let holdMode = false;
        const serverId = await homes.addHome({ name: 'material', serverUrl: 'https://material.example.test',
            accountId: 'account-a', credentials: original.credentials, accountEncryptionMode: 'e2ee' });
        homes.answer(serverId, '/v1/account/encryption', { body: { mode: 'e2ee', updatedAt: 1 },
            select: () => holdMode ? { body: { mode: 'e2ee', updatedAt: 1 }, respondAfter: mode.promise } : undefined });
        homes.answer(serverId, '/v1/account/encryption/currentness', { select: () => ({ body: { mode: 'e2ee', version: 1,
            signingKeyFingerprint: null, contentKeyFingerprint: binding.fingerprint, updatedAt: 1,
            recipientEnvelopeReadiness: { status: 'available' } } }) });
        homes.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: ProjectAccountRowListResponseV1Schema.parse({
            status: 'listed', coverage: 'complete', rows: [],
        }) });
        await runtime.setActiveServer({ serverId });
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const home = (await import('@/sync/domains/server/serverProfiles')).getServerProfileById(serverId)!;
        expect(await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId }, original.credentials)).toBe(true);
        await connection.switchConnectionToActiveServer();
        const { storage } = await import('@/sync/domains/state/storage');
        const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
        storage.getState().activateProfileScope({ serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'account-a' });
        const lifetime = scope.captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected current E2EE Account owner');
        binding = refreshed;
        expect(await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId }, refreshed.credentials)).toBe(true);
        holdMode = true;
        const switching = connection.switchConnectionToActiveServer();
        try {
            await flushHookEffects({ cycles: 30 });
            expect(lifetime.isCurrent()).toBe(false);
            mode.resolve();
            expect(await switching).toEqual(refreshed.credentials);
            expect(connection.isAppliedActiveServerRuntimeAvailable()).toBe(true);
        } finally {
            mode.resolve();
            await switching;
        }
    });
});
