import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MCP_SIGN_IN_CONNECTED_SERVICE_REF_V1 } from '@happier-dev/protocol/mcp/oauth/mcpOAuthClientIdentityV1';
import { QualifiedConnectedAccountProfileV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import type { McpServerCatalogEntryV1, McpServersSettingsV1 } from '@happier-dev/protocol/mcp/servers/settingsV1';

import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import type { SystemTaskRunner } from '@/components/systemTasks/types';
import { primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import type { AccountPetMetadata } from '@/sync/domains/pets/accountPetLibraryTypes';
import type { LocalPetSourceMetadata } from '@/sync/domains/pets/localPetSourceTypes';
import { profileParse } from '@/sync/domains/profiles/profile';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { getActiveServerSnapshot, removeServerProfile, setActiveServerId } from '@/sync/domains/server/serverProfiles';
import { upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { localSettingsDefaults } from '@/sync/domains/settings/localSettings';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { storage } from '@/sync/domains/state/storageStore';
import { markChangedStorageKeys } from '@/sync/domains/state/storageSubscriptions';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { useSyncedAccountName } from '@/components/account/useSyncedAccountName';
import { ClientActionReverseRuntime } from '@/components/appShell/runtime/ClientActionReverseRuntime';
import { useThisComputerSetupPreflight } from '@/components/onboarding/checklists/setupThisComputer/useThisComputerSetupPreflight';
import { useSelectedPetPackage } from '@/components/pets/source/useSelectedPetPackage';
import { SESSIONS_LIBRARY_VIEW, useSessionsLibraryCoverage } from '@/components/sessions/library/useSessionsLibraryCoverage';
import {
    buildSessionListFilterQueryHomes,
    resolveSessionListViewContextDefaults,
} from '@/components/sessions/shell/search/sessionListViewFilters';
import { useReachMachines } from '@/sync/domains/capabilities/reach/useReachProjection';
import { useMcpServerSignIn } from '@/components/settings/mcpServers/signIn/useMcpServerSignIn';
import { useMcpSignInViewOf } from '@/components/settings/mcpServers/signIn/useMcpSignInViewOf';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('@expo/vector-icons', async () => {
    const { createExpoVectorIconsMock } = await import('@/dev/testkit/mocks/icons');
    return createExpoVectorIconsMock();
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock().module;
});

vi.mock('@/sync/sync', async (importOriginal) => {
    const original = await importOriginal<typeof import('@/sync/sync')>();
    return {
        ...original,
        retainArtifactBodies: () => () => {},
        sync: {
            ...original.sync,
            observeArtifactInventory: () => () => {},
            requestArtifactInventoryRead: () => {},
            hydrateSessionApprovalArtifacts: async () => {},
        },
    };
});

const initialStorageState = storage.getInitialState();
const createdServerIds: string[] = [];
const originalServerId = getActiveServerSnapshot().serverId;

afterEach(async () => {
    await standardCleanup();
    retireActiveServerAccountScopeLifetime();
    storage.setState(initialStorageState, true);
    for (const id of createdServerIds.splice(0)) {
        try {
            removeServerProfile(id);
        } catch {
            // ignore already-removed server profile
        }
    }
    if (originalServerId) {
        try {
            setActiveServerId(originalServerId);
        } catch {
            // ignore if original server is no longer present
        }
    }
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

function createTrackedMap<T extends Record<string, unknown>>(
    entries: T,
    watchedKey: string,
    onRead: () => void,
): T {
    return new Proxy(entries, {
        get(target, prop, receiver) {
            if (prop === watchedKey) {
                onRead();
            }
            return Reflect.get(target, prop, receiver);
        },
    });
}

function createAccountPetFixture(
    accountPetId: string,
    spriteVersionNumber: NonNullable<AccountPetMetadata['manifest']['spriteVersionNumber']> = 1,
): AccountPetMetadata {
    return {
        accountPetId,
        packageFormat: 'codex-compatible-atlas-v1',
        manifest: {
            id: accountPetId,
            displayName: `Pet ${accountPetId}`,
            description: 'Test account pet',
            spritesheetPath: 'spritesheet.webp',
            spriteVersionNumber,
        },
        spritesheetAssetRef: {
            assetId: accountPetId,
            mediaType: 'image/webp',
            digest: `sha256:${accountPetId}-${spriteVersionNumber}`,
            sizeBytes: 128,
        },
        digest: `sha256:${accountPetId}-${spriteVersionNumber}`,
        sizeBytes: 128,
        createdAt: 1,
        updatedAt: spriteVersionNumber,
        origin: { kind: 'manualImport' },
    };
}

function createLocalPetSourceFixture(
    sourceKey: string,
    serverId: string,
    spriteVersionNumber: NonNullable<LocalPetSourceMetadata['spriteVersionNumber']> = 1,
): LocalPetSourceMetadata {
    return {
        kind: 'happierManagedLocal',
        sourceKey,
        petId: sourceKey,
        displayName: `Local ${sourceKey}`,
        mediaType: 'image/webp',
        spriteVersionNumber,
        digest: `sha256:${sourceKey}-${spriteVersionNumber}`,
        sizeBytes: 64,
        daemonTarget: { serverId, machineId: 'm-pet' },
    };
}

const inactiveRunner: SystemTaskRunner = {
    mode: 'unavailable',
    start: () => {
        throw new Error('Unexpected system task start in preflight scope cost test');
    },
    getActiveSetupTask: () => null,
    subscribeActiveSetupTask: () => () => {},
    cancel: async () => {},
    respond: async () => {},
    getSnapshot: () => null,
    subscribe: () => () => {},
};

describe('Unscoped useStorage sweep Wave 2 cost contracts', () => {
    it('keeps useSelectedPetPackage at 0 selector reads and 0 renders across 20 unrelated accountPetsById and localPetSourcesBySourceKey updates while propagating owned changes', async () => {
        const home = await upsertAndActivateServer({ serverUrl: 'https://wave2-pets.test' });
        createdServerIds.push(home.id);
        setActiveServerId(home.id);
        primeServerFeaturesSnapshot({
            serverId: home.id,
            snapshot: {
                status: 'ready',
                features: createRootLayoutFeaturesResponse({
                    features: { pets: { companion: { enabled: true }, sync: { enabled: true } } },
                }),
            },
        });
        vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ features: {} }), {
            headers: { 'Content-Type': 'application/json' },
        })));

        const TARGET_ACCOUNT_PET = 'pet-target';
        const OTHER_ACCOUNT_PET = 'pet-other';
        const TARGET_LOCAL_KEY = 'local-target';
        const OTHER_LOCAL_KEY = 'local-other';

        const targetAccountPet = createAccountPetFixture(TARGET_ACCOUNT_PET, 1);
        const targetLocalSource = createLocalPetSourceFixture(TARGET_LOCAL_KEY, home.id, 1);

        let accountPetReads = 0;
        let localSourceReads = 0;

        storage.setState((state) => ({
            ...state,
            settings: {
                ...settingsDefaults,
                ...state.settings,
                experiments: true,
                featureToggles: { ...state.settings.featureToggles, 'pets.companion': true, 'pets.sync': true },
                petsEnabled: true,
                petsSelectedPetRef: { kind: 'accountPet', accountPetId: TARGET_ACCOUNT_PET },
            },
            localSettings: {
                ...localSettingsDefaults,
                ...state.localSettings,
                petsEnabledOverride: 'inherit',
                petsSelectedPetOverride: { kind: 'happierManagedLocal', sourceKey: TARGET_LOCAL_KEY },
            },
            accountPetsById: createTrackedMap(
                { [TARGET_ACCOUNT_PET]: targetAccountPet },
                TARGET_ACCOUNT_PET,
                () => { accountPetReads += 1; },
            ),
            localPetSourcesBySourceKey: createTrackedMap(
                { [TARGET_LOCAL_KEY]: targetLocalSource },
                TARGET_LOCAL_KEY,
                () => { localSourceReads += 1; },
            ),
        }));

        let renders = 0;
        const hook = await renderHook(() => {
            renders += 1;
            return useSelectedPetPackage();
        });

        expect(hook.getCurrent().source).toMatchObject({
            kind: 'happierManagedLocal',
            sourceKey: TARGET_LOCAL_KEY,
            spriteVersionNumber: 1,
        });

        accountPetReads = 0;
        localSourceReads = 0;
        const rendersBefore = renders;

        let plainAccountPets: Record<string, AccountPetMetadata> = { [TARGET_ACCOUNT_PET]: targetAccountPet };
        let plainLocalSources: Record<string, LocalPetSourceMetadata> = { [TARGET_LOCAL_KEY]: targetLocalSource };

        for (let tick = 1; tick <= 20; tick += 1) {
            await act(async () => {
                const prev = storage.getState();
                const spriteVersionNumber = tick % 2 === 0 ? 1 : 2;
                plainAccountPets = { ...plainAccountPets, [OTHER_ACCOUNT_PET]: createAccountPetFixture(OTHER_ACCOUNT_PET, spriteVersionNumber) };
                plainLocalSources = { ...plainLocalSources, [OTHER_LOCAL_KEY]: createLocalPetSourceFixture(OTHER_LOCAL_KEY, home.id, spriteVersionNumber) };
                storage.setState({
                    accountPetsById: markChangedStorageKeys(
                        createTrackedMap(
                            plainAccountPets,
                            TARGET_ACCOUNT_PET,
                            () => { accountPetReads += 1; },
                        ),
                        prev.accountPetsById,
                        [OTHER_ACCOUNT_PET],
                    ),
                    localPetSourcesBySourceKey: markChangedStorageKeys(
                        createTrackedMap(
                            plainLocalSources,
                            TARGET_LOCAL_KEY,
                            () => { localSourceReads += 1; },
                        ),
                        prev.localPetSourcesBySourceKey,
                        [OTHER_LOCAL_KEY],
                    ),
                });
            });
        }

        console.info(`WAVE2_PETS_UNRELATED_READS ${JSON.stringify({
            accountPetReads,
            localSourceReads,
            renders: renders - rendersBefore,
        })}`);

        expect(accountPetReads).toBe(0);
        expect(localSourceReads).toBe(0);
        expect(renders - rendersBefore).toBe(0);

        // Real store writer parity for owned local pet source update.
        await act(async () => {
            storage.getState().upsertLocalPetSources([createLocalPetSourceFixture(TARGET_LOCAL_KEY, home.id, 2)]);
        });
        expect(hook.getCurrent().source).toMatchObject({
            kind: 'happierManagedLocal',
            sourceKey: TARGET_LOCAL_KEY,
            spriteVersionNumber: 2,
        });

        // Switch override to inherit so accountPet is active, then verify owned accountPet write propagates.
        await act(async () => {
            storage.setState((state) => ({
                ...state,
                localSettings: {
                    ...state.localSettings,
                    petsSelectedPetOverride: { kind: 'inherit' },
                },
            }));
        });
        expect(hook.getCurrent().source).toMatchObject({
            kind: 'accountPet',
            accountPetId: TARGET_ACCOUNT_PET,
            spriteVersionNumber: 1,
        });

        await act(async () => {
            storage.getState().upsertAccountPet(createAccountPetFixture(TARGET_ACCOUNT_PET, 2));
        });
        expect(hook.getCurrent().source).toMatchObject({
            kind: 'accountPet',
            accountPetId: TARGET_ACCOUNT_PET,
            spriteVersionNumber: 2,
        });

        await hook.unmount();
    });

    it('keeps useSessionsLibraryCoverage at 0 selector reads and 0 renders across 20 unrelated sessionListQueryMembershipByKey writes while propagating owned query updates', async () => {
        const home = await upsertAndActivateServer({ serverUrl: 'https://wave2-library-coverage.test' });
        createdServerIds.push(home.id);
        setActiveServerId(home.id);
        const accountId = 'acct-wave2-lib';
        const credentials = {
            token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.sig`,
            secret: 'test-secret',
        };
        await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, credentials);

        const targetHomes = buildSessionListFilterQueryHomes(
            resolveSessionListViewContextDefaults(SESSIONS_LIBRARY_VIEW, [home.id], 'all').defaults,
            { storage: 'active', includeInactive: true, mountedHomeServerIds: [home.id] },
        );
        const targetQueryKey = targetHomes[0]!.queryKey;
        const otherQueryKey = `${targetQueryKey}::unrelated-search`;

        let targetKeyReads = 0;
        storage.setState({
            sessionListQueryMembershipByKey: createTrackedMap(
                {
                    [targetQueryKey]: {
                        serverId: home.id,
                        accountId,
                        sessionIds: ['s-initial'],
                        coverage: 'partial' as const,
                    },
                },
                targetQueryKey,
                () => { targetKeyReads += 1; },
            ),
        });

        let renders = 0;
        const hook = await renderHook(() => {
            renders += 1;
            return useSessionsLibraryCoverage(true);
        });

        await vi.waitFor(() => {
            expect(hook.getCurrent()).toEqual({ count: 1, coverage: 'partial' });
        });

        targetKeyReads = 0;
        const rendersBefore = renders;

        let plainMembershipByKey: Record<string, any> = {
            [targetQueryKey]: {
                serverId: home.id,
                accountId,
                sessionIds: ['s-initial'],
                coverage: 'partial' as const,
            },
        };

        for (let tick = 1; tick <= 20; tick += 1) {
            await act(async () => {
                const prev = storage.getState();
                plainMembershipByKey = {
                    ...plainMembershipByKey,
                    [otherQueryKey]: {
                        serverId: home.id,
                        accountId,
                        sessionIds: [`s-other-${tick}`],
                        coverage: 'partial' as const,
                    },
                };
                storage.setState({
                    sessionListQueryMembershipByKey: markChangedStorageKeys(
                        createTrackedMap(
                            plainMembershipByKey,
                            targetQueryKey,
                            () => { targetKeyReads += 1; },
                        ),
                        prev.sessionListQueryMembershipByKey,
                        [otherQueryKey],
                    ),
                });
            });
        }

        console.info(`WAVE2_LIBRARY_COVERAGE_UNRELATED_READS ${JSON.stringify({
            targetKeyReads,
            renders: renders - rendersBefore,
        })}`);

        expect(targetKeyReads).toBe(0);
        expect(renders - rendersBefore).toBe(0);

        // Real store writer parity for owned queryKey.
        await act(async () => {
            storage.getState().commitSessionListQueryMembership(targetQueryKey, {
                serverId: home.id,
                accountId,
                sessionIds: ['s-1', 's-2', 's-3'],
                coverage: 'complete',
            });
        });
        expect(hook.getCurrent()).toEqual({ count: 3, coverage: 'complete' });

        await hook.unmount();
    });

    it('keeps profile-field consumers (useSyncedAccountName, useMcpSignInViewOf, useMcpServerSignIn, useThisComputerSetupPreflight, ClientActionReverseRuntime) at 0 selector reads and 0 renders across 20 unrelated profile field updates while propagating owned field changes', async () => {
        const home = await upsertAndActivateServer({ serverUrl: 'https://wave2-profile-scope.test' });
        createdServerIds.push(home.id);
        await setActiveServerId(home.id);
        publishAppliedActiveServerSnapshot({ serverId: home.id, serverUrl: home.serverUrl, generation: 0 });
        const scope = { serverId: home.id, accountId: 'acct-wave2-profile' } as const;

        const baseProfile = profileParse({
            id: scope.accountId,
            name: 'Grace Hopper',
            username: 'ghopper',
            firstName: 'Initial',
            connectedAccountsV4: [],
        });
        const stableGrants = baseProfile.connectedAccountsV4;

        const reads = {
            id: 0,
            name: 0,
            username: 0,
            connectedAccountsV4: 0,
        };

        const makeTrackedProfile = (firstName: string, timestamp: number) => {
            const next = { ...baseProfile, firstName, timestamp };
            Object.defineProperty(next, 'id', {
                enumerable: true,
                configurable: true,
                get() {
                    reads.id += 1;
                    return baseProfile.id;
                },
            });
            Object.defineProperty(next, 'name', {
                enumerable: true,
                configurable: true,
                get() {
                    reads.name += 1;
                    return baseProfile.name;
                },
            });
            Object.defineProperty(next, 'username', {
                enumerable: true,
                configurable: true,
                get() {
                    reads.username += 1;
                    return baseProfile.username;
                },
            });
            Object.defineProperty(next, 'connectedAccountsV4', {
                enumerable: true,
                configurable: true,
                get() {
                    reads.connectedAccountsV4 += 1;
                    return stableGrants;
                },
            });
            return next;
        };

        const credentials = {
            token: `e30.${Buffer.from(JSON.stringify({ sub: scope.accountId })).toString('base64url')}.sig`,
            secret: 'test-secret',
        };
        await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, credentials);

        const onlineMachine = createMachineFixture({ id: 'm1', active: true, activeAt: Date.now() });
        storage.setState({
            profileScope: scope,
            settingsScope: scope,
            profile: makeTrackedProfile('Initial', 1),
            machines: { [onlineMachine.id]: onlineMachine },
            machineListByServerId: { [home.id]: [onlineMachine] },
            machineListStatusByServerId: { [home.id]: 'idle' },
        });
        storage.getState().replaceMachineDisplays([onlineMachine], {
            sourceServerId: scope.serverId,
            sourceAccountId: scope.accountId,
        });

        const mcpServer = {
            id: 'linear',
            name: 'Linear',
            transport: 'http',
            env: {},
            createdAt: 1,
            updatedAt: 1,
            remote: {
                url: 'https://mcp.linear.app/mcp',
                headers: {},
                auth: { kind: 'oauth' },
            },
        } as unknown as McpServerCatalogEntryV1;
        const mcpSettings = {
            v: 1,
            strictMode: false,
            servers: [mcpServer],
            bindings: [],
        } as unknown as McpServersSettingsV1;
        const onlineMachines = [{ machineId: 'm1', name: 'devbox', online: true }];

        // Measure standalone useReachMachines() baseline across 20 identical unrelated profile writes.
        // useMcpSignInViewOf composes useReachMachines -> useMachineAgentAuthentication (scoped in Wave 1);
        // subtracting this standalone baseline isolates Wave 2's own profile-field consumers.
        const reachBaselineHook = await renderHook(() => useReachMachines());
        reads.id = 0;
        reads.name = 0;
        reads.username = 0;
        reads.connectedAccountsV4 = 0;
        for (let tick = 1; tick <= 20; tick += 1) {
            await act(async () => {
                const prev = storage.getState();
                storage.setState({
                    profile: markChangedStorageKeys(
                        makeTrackedProfile(`Baseline ${tick}`, tick + 1),
                        prev.profile,
                        ['firstName', 'timestamp'],
                    ),
                });
            });
        }
        const reachBaselineConnectedAccountsV4Reads = reads.connectedAccountsV4;
        await reachBaselineHook.unmount();
        storage.setState({ profile: makeTrackedProfile('Initial', 1) });

        let syncedNameRenders = 0;
        let mcpViewOfRenders = 0;
        let mcpSignInRenders = 0;
        let preflightRenders = 0;
        let reverseRuntimeRenders = 0;

        const syncedNameHook = await renderHook(() => {
            syncedNameRenders += 1;
            return useSyncedAccountName(scope);
        });
        const mcpViewOfHook = await renderHook(() => {
            mcpViewOfRenders += 1;
            return useMcpSignInViewOf(mcpSettings, scope);
        });
        const mcpSignInHook = await renderHook(() => {
            mcpSignInRenders += 1;
            return useMcpServerSignIn(mcpServer, onlineMachines, { scope });
        });
        const preflightHook = await renderHook(() => {
            preflightRenders += 1;
            return useThisComputerSetupPreflight({ enabled: false, runner: inactiveRunner });
        });

        function ReverseRuntimeProbe() {
            reverseRuntimeRenders += 1;
            return <ClientActionReverseRuntime sideChatOnly />;
        }
        const reverseRuntimeScreen = await renderScreen(<ReverseRuntimeProbe />);

        expect(syncedNameHook.getCurrent()).toEqual({ name: 'Grace Hopper', label: 'Grace Hopper' });
        await vi.waitFor(() => {
            expect(mcpViewOfHook.getCurrent()('linear')?.state).toBe('not_connected');
        });
        expect(mcpSignInHook.getCurrent().view?.state).toBe('not_connected');
        expect(preflightHook.getCurrent().uiAccountId).toBe(scope.accountId);

        reads.id = 0;
        reads.name = 0;
        reads.username = 0;
        reads.connectedAccountsV4 = 0;
        const beforeRenders = {
            syncedName: syncedNameRenders,
            mcpViewOf: mcpViewOfRenders,
            mcpSignIn: mcpSignInRenders,
            preflight: preflightRenders,
            reverseRuntime: reverseRuntimeRenders,
        };

        // 20 unrelated profile field mutations (firstName + timestamp).
        for (let tick = 1; tick <= 20; tick += 1) {
            await act(async () => {
                const prev = storage.getState();
                storage.setState({
                    profile: markChangedStorageKeys(
                        makeTrackedProfile(`Tick ${tick}`, tick + 1),
                        prev.profile,
                        ['firstName', 'timestamp'],
                    ),
                });
            });
        }

        console.info(`WAVE2_PROFILE_UNRELATED_READS ${JSON.stringify({
            reads,
            renders: {
                syncedName: syncedNameRenders - beforeRenders.syncedName,
                mcpViewOf: mcpViewOfRenders - beforeRenders.mcpViewOf,
                mcpSignIn: mcpSignInRenders - beforeRenders.mcpSignIn,
                preflight: preflightRenders - beforeRenders.preflight,
                reverseRuntime: reverseRuntimeRenders - beforeRenders.reverseRuntime,
            },
        })}`);

        expect({
            id: reads.id,
            name: reads.name,
            username: reads.username,
            connectedAccountsV4: reads.connectedAccountsV4 - reachBaselineConnectedAccountsV4Reads,
        }).toEqual({
            id: 0,
            name: 0,
            username: 0,
            connectedAccountsV4: 0,
        });
        expect(syncedNameRenders - beforeRenders.syncedName).toBe(0);
        expect(mcpViewOfRenders - beforeRenders.mcpViewOf).toBe(0);
        expect(mcpSignInRenders - beforeRenders.mcpSignIn).toBe(0);
        expect(preflightRenders - beforeRenders.preflight).toBe(0);
        expect(reverseRuntimeRenders - beforeRenders.reverseRuntime).toBe(0);

        // Reactivity parity via real applyProfile (no markChangedStorageKeys):
        // 1. Update name + username -> useSyncedAccountName updates.
        await act(async () => {
            storage.getState().applyProfile(profileParse({
                ...baseProfile,
                name: 'Ada Lovelace',
                username: 'alovelace',
            }));
        });
        expect(syncedNameHook.getCurrent()).toEqual({ name: 'Ada Lovelace', label: 'Ada Lovelace' });

        // 2. Update connectedAccountsV4 -> useMcpSignInViewOf & useMcpServerSignIn update.
        const linearGrant = QualifiedConnectedAccountProfileV4Schema.parse({
            ref: { service: MCP_SIGN_IN_CONNECTED_SERVICE_REF_V1, accountId: 'linear' },
            status: 'needs_reauth',
            authenticationModeId: 'oauth',
            configurationReady: true,
            configurationRevision: 'config-1',
            kind: 'oauth',
            revisionSemantics: 'revisioned',
            credentialRevision: 'csr_0000000000000000000001',
            providerIdentity: { email: 'ada@acme.dev' },
            scopes: ['read'],
        });
        await act(async () => {
            storage.getState().applyProfile(profileParse({
                ...baseProfile,
                name: 'Ada Lovelace',
                username: 'alovelace',
                connectedAccountsV4: [linearGrant],
            }));
        });
        expect(mcpViewOfHook.getCurrent()('linear')).toEqual({ state: 'expired', reason: 'expired' });
        expect(mcpSignInHook.getCurrent().view).toEqual({ state: 'expired', reason: 'expired' });

        // 3. Update profile.id -> useThisComputerSetupPreflight updates uiAccountId, useSyncedAccountName drops to null.
        await act(async () => {
            storage.getState().applyProfile(profileParse({
                ...baseProfile,
                id: 'acct-wave2-switched',
                name: 'Ada Lovelace',
                username: 'alovelace',
                connectedAccountsV4: [linearGrant],
            }));
        });
        expect(preflightHook.getCurrent().uiAccountId).toBe('acct-wave2-switched');
        expect(syncedNameHook.getCurrent()).toBeNull();

        await reverseRuntimeScreen.unmount();
        await preflightHook.unmount();
        await mcpSignInHook.unmount();
        await mcpViewOfHook.unmount();
        await syncedNameHook.unmount();
    });
});
