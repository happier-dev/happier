import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MachinePoolPrivateViewV1, MachinePoolViewV1 } from '@happier-dev/protocol/machines/pools/v1';

// Genuine third-party render boundary; these pool projection tests never render Markdown.
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: (text: string) => [{ text, reveal: false }],
}));

import { TokenStorage } from '@/auth/storage/tokenStorage';
import { flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createMachinePoolPrivateViewFixture, createMachinePoolViewFixture } from '@/dev/testkit/fixtures/machinePoolFixtures';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { buildServerFeaturesResponse } from '@/hooks/server/serverFeaturesTestUtils';
import { invalidateAccountEncryptionModeCache } from '@/sync/api/account/apiAccountEncryptionMode';
import { getServerFeaturesSnapshot, resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import {
    resetServerProfilesRuntimeForTests,
    resolveServerProfileScopeIdForIdentifier,
    upsertServerProfile,
} from '@/sync/domains/server/serverProfiles';
import { upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { getStorage, storage } from '@/sync/domains/state/storage';
import * as storageSubscriptions from '@/sync/domains/state/storageSubscriptions';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import * as machinePoolSyncRuntime from './machinePoolSyncRuntime';
import {
    useMachinePoolProjections,
    useMachinePoolView,
    type MachinePoolProjection,
    type MachinePoolProjectionScope,
} from './useMachinePoolProjections';

await import('@/sync/ops/actions/defaultActionExecutor');

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const initialStorageState = getStorage().getState();

const POOL_A_ID = '00000000-0000-4000-8000-000000000101';
const POOL_B_ID = '00000000-0000-4000-8000-000000000102';
const POOL_C_ID = '00000000-0000-4000-8000-000000000103';

const POOL_STORE_ROOT_KEYS = new Set<PropertyKey>([
    'machinePoolListByServerId',
    'machinePoolListStatusByServerId',
    'machinePoolAccountIdByServerId',
]);

function makePool(id: string, name: string, revision: number): MachinePoolViewV1 {
    return createMachinePoolViewFixture({ id, name, revision, memberMachineIds: [] });
}

function makePoolWire(view: MachinePoolViewV1): MachinePoolPrivateViewV1 {
    return createMachinePoolPrivateViewFixture(view);
}

function installPoolSubscriptionSpy() {
    let deliveries = 0;
    let activeWholePoolMapSubs = 0;
    const origSubscribePaths = storageSubscriptions.subscribeStoragePaths;
    vi.spyOn(storageSubscriptions, 'subscribeStoragePaths').mockImplementation((paths, listener) => {
        const watchesPool = paths.some((path) => path.length >= 2 && path[0] === 'state' && POOL_STORE_ROOT_KEYS.has(path[1]!));
        const watchesWholePoolMap = paths.some((path) => path.length === 2 && path[0] === 'state' && POOL_STORE_ROOT_KEYS.has(path[1]!));
        if (watchesWholePoolMap) {
            activeWholePoolMapSubs += 1;
        }
        const dispose = origSubscribePaths(paths, (event) => {
            if (watchesPool && event.kind === 'state') {
                deliveries += 1;
            }
            listener(event);
        });
        let active = true;
        return () => {
            if (!active) return;
            active = false;
            if (watchesWholePoolMap) {
                activeWholePoolMapSubs -= 1;
            }
            dispose();
        };
    });
    return {
        get deliveries() {
            return deliveries;
        },
        get activeWholePoolMapSubs() {
            return activeWholePoolMapSubs;
        },
        resetDeliveries() {
            deliveries = 0;
        },
    };
}

describe('useMachinePoolProjections scoped storage subscription cost contracts (mounted React.Profiler + 4 controls)', () => {
    let homeAId = '';
    let homeBId = '';
    let scopeIdA = '';
    let scopeIdB = '';
    let serverPoolsByHost: Record<string, MachinePoolPrivateViewV1[]> = {};

    beforeEach(async () => {
        machinePoolSyncRuntime.resetMachinePoolSyncRuntimeForTests();
        retireActiveServerAccountScopeLifetime();
        resetServerFeaturesClientForTests();
        invalidateAccountEncryptionModeCache();
        resetServerProfilesRuntimeForTests();
        getStorage().setState(initialStorageState, true);

        homeAId = (await upsertAndActivateServer({
            serverUrl: 'https://pool-scope-home-a.test',
            name: 'Pool Home A',
        })).id;
        homeBId = (await upsertServerProfile({
            serverUrl: 'https://pool-scope-home-b.test',
            name: 'Pool Home B',
        })).id;
        scopeIdA = resolveServerProfileScopeIdForIdentifier(homeAId) || homeAId;
        scopeIdB = resolveServerProfileScopeIdForIdentifier(homeBId) || homeBId;

        const poolA1 = makePool(POOL_A_ID, 'Alpha Pool', 1);
        const poolB1 = makePool(POOL_B_ID, 'Beta Pool', 1);
        serverPoolsByHost = {
            'pool-scope-home-a.test': [makePoolWire(poolA1)],
            'pool-scope-home-b.test': [makePoolWire(poolB1)],
        };

        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockImplementation(async (serverUrl) => ({
            token: String(serverUrl).includes('pool-scope-home-b.test')
                ? createAccountTokenForTests('account-pool-b')
                : createAccountTokenForTests('account-pool-a'),
        }));

        const features = buildServerFeaturesResponse();
        const enabledFeaturesResponse = () => Response.json({
            ...features,
            features: {
                ...features.features,
                machines: { ...features.features.machines, pools: { enabled: true } },
            },
        });
        vi.stubGlobal('fetch', vi.fn(async () => enabledFeaturesResponse()));
        await getServerFeaturesSnapshot({ serverId: homeAId, force: true });
        await getServerFeaturesSnapshot({ serverId: homeBId, force: true });

        setRuntimeFetch(async (url) => {
            const parsed = new URL(String(url));
            if (parsed.pathname === '/v1/features') return enabledFeaturesResponse();
            if (parsed.pathname === '/v1/auth/ping') return Response.json({ ok: true });
            if (parsed.pathname === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (parsed.pathname === '/v1/account/encryption/currentness') {
                return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            }
            if (parsed.pathname === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 0 });
            if (parsed.pathname === '/v1/machines/pools/list') {
                return Response.json({ pools: serverPoolsByHost[parsed.host] ?? [] });
            }
            throw new Error(`Unexpected pool request: ${parsed.href}`);
        });

        storage.setState({
            profileScope: { serverId: scopeIdA, accountId: 'account-pool-a' },
            settingsScope: { serverId: scopeIdA, accountId: 'account-pool-a' },
            machinePoolListByServerId: {},
            machinePoolListStatusByServerId: {},
            machinePoolAccountIdByServerId: {},
        });
        storage.getState().beginMachinePoolAccountScope(scopeIdA, 'account-pool-a');
        storage.getState().replaceMachinePools([poolA1], { sourceServerId: scopeIdA, sourceAccountId: 'account-pool-a' });
        storage.getState().beginMachinePoolAccountScope(scopeIdB, 'account-pool-b');
        storage.getState().replaceMachinePools([poolB1], { sourceServerId: scopeIdB, sourceAccountId: 'account-pool-b' });
    });

    afterEach(async () => {
        await standardCleanup();
        resetRuntimeFetch();
        resetServerFeaturesClientForTests();
        machinePoolSyncRuntime.resetMachinePoolSyncRuntimeForTests();
        invalidateAccountEncryptionModeCache();
        retireActiveServerAccountScopeLifetime();
        resetServerProfilesRuntimeForTests();
        getStorage().setState(initialStorageState, true);
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
    });

    it('scopes pool subscriptions to addressed Home scopeIds and EMPTY_STORAGE_SCOPE for empty scopes with 0 foreign-Home wakes/lifecycle rebuilds and 4 controls', async () => {
        const poolSpy = installPoolSubscriptionSpy();
        const lifecycleReadersSpy = vi.spyOn(machinePoolSyncRuntime, 'createMachinePoolLifecycleReaders');

        let projectionsCommits = 0;
        let emptyViewCommits = 0;
        let latestProjections: readonly MachinePoolProjection[] = [];
        let latestPoolView: MachinePoolViewV1 | null = null;

        const ProjectionsProbe = React.memo(function ProjectionsProbe(props: Readonly<{
            scopes: readonly MachinePoolProjectionScope[];
        }>) {
            latestProjections = useMachinePoolProjections(props.scopes);
            return null;
        });

        const PoolViewProbe = React.memo(function PoolViewProbe(props: Readonly<{
            serverId: string;
            poolId: string | null;
        }>) {
            latestPoolView = useMachinePoolView(props.serverId, props.poolId);
            return null;
        });

        function Harness(props: Readonly<{
            scopes: readonly MachinePoolProjectionScope[];
            viewServerId: string;
            viewPoolId: string | null;
        }>) {
            return (
                <>
                    <React.Profiler id="pool-projections" onRender={() => { projectionsCommits += 1; }}>
                        <ProjectionsProbe scopes={props.scopes} />
                    </React.Profiler>
                    <React.Profiler id="pool-view" onRender={() => { emptyViewCommits += 1; }}>
                        <PoolViewProbe serverId={props.viewServerId} poolId={props.viewPoolId} />
                    </React.Profiler>
                </>
            );
        }

        const scopesHomeA: readonly MachinePoolProjectionScope[] = [{ serverId: homeAId, machines: [] }];
        const scopesHomeB: readonly MachinePoolProjectionScope[] = [{ serverId: homeBId, machines: [] }];
        const emptyScopes: readonly MachinePoolProjectionScope[] = [];

        const screen = await renderScreen(
            <Harness scopes={scopesHomeA} viewServerId={homeAId} viewPoolId={null} />,
        );
        try {
            await vi.waitFor(() => {
                expect(latestProjections[0]?.ready).toBe(true);
                expect(latestProjections[0]?.pools[0]?.pool.name).toBe('Alpha Pool');
            }, { timeout: 10_000 });
            await flushHookEffects({ cycles: 2 });
            expect(latestPoolView).toBeNull();
            // Zero whole-map subscriptions on machinePoolListByServerId / Status / AccountId.
            expect(poolSpy.activeWholePoolMapSubs).toBe(0);

            poolSpy.resetDeliveries();
            lifecycleReadersSpy.mockClear();
            projectionsCommits = 0;
            emptyViewCommits = 0;

            // 1. Foreign-Home pool list, status, and accountId churn (10 ticks) -> 0 deliveries, 0 commits, 0 lifecycle recreations.
            for (let step = 1; step <= 10; step += 1) {
                await act(async () => {
                    storage.getState().patchMachinePool(
                        makePool(POOL_B_ID, `Beta Pool v${step}`, step + 1),
                        { sourceServerId: scopeIdB, sourceAccountId: 'account-pool-b' },
                    );
                    storage.getState().setMachinePoolListStatus(scopeIdB, step === 5 || step % 2 === 0 ? 'idle' : 'loading');
                    storage.getState().beginMachinePoolAccountScope('foreign-home-c', `account-c-${step}`);
                    storage.getState().replaceMachinePools(
                        [makePool(POOL_C_ID, `Gamma Pool v${step}`, step)],
                        { sourceServerId: 'foreign-home-c', sourceAccountId: `account-c-${step}` },
                    );
                });
            }
            expect(poolSpy.deliveries).toBe(0);
            expect(projectionsCommits).toBe(0);
            expect(emptyViewCommits).toBe(0);
            expect(lifecycleReadersSpy).toHaveBeenCalledTimes(0);
            expect(latestProjections[0]?.pools[0]?.pool.name).toBe('Alpha Pool');

            // 2. Positive control: same-Home pool patch commits ProjectionsProbe while empty PoolViewProbe stays at 0 commits.
            await act(async () => {
                storage.getState().patchMachinePool(
                    makePool(POOL_A_ID, 'Alpha Pool Renamed', 2),
                    { sourceServerId: scopeIdA, sourceAccountId: 'account-pool-a' },
                );
            });
            expect(poolSpy.deliveries).toBeGreaterThan(0);
            expect(projectionsCommits).toBeGreaterThan(0);
            expect(emptyViewCommits).toBe(0);
            expect(latestProjections[0]?.pools[0]?.pool.name).toBe('Alpha Pool Renamed');

            // Addressing POOL_A_ID via useMachinePoolView immediately surfaces the renamed pool.
            await screen.update(
                <Harness scopes={scopesHomeA} viewServerId={homeAId} viewPoolId={POOL_A_ID} />,
            );
            await vi.waitFor(() => {
                expect(latestPoolView?.pool.name).toBe('Alpha Pool Renamed');
            }, { timeout: 10_000 });

            // 3. Home switch (homeA -> homeB) & empty-scopes detachment: 0 deliveries on retired Home or while empty.
            await screen.update(
                <Harness scopes={scopesHomeB} viewServerId={homeAId} viewPoolId={null} />,
            );
            await vi.waitFor(() => {
                expect(latestProjections[0]?.serverId).toBe(homeBId);
                expect(latestProjections[0]?.ready).toBe(true);
                expect(latestProjections[0]?.pools[0]?.pool.name).toBe('Beta Pool v10');
            }, { timeout: 10_000 });
            expect(poolSpy.activeWholePoolMapSubs).toBe(0);

            poolSpy.resetDeliveries();
            lifecycleReadersSpy.mockClear();
            projectionsCommits = 0;
            emptyViewCommits = 0;
            for (let step = 1; step <= 5; step += 1) {
                await act(async () => {
                    storage.getState().patchMachinePool(
                        makePool(POOL_A_ID, `Retired Alpha ${step}`, 10 + step),
                        { sourceServerId: scopeIdA, sourceAccountId: 'account-pool-a' },
                    );
                    storage.getState().setMachinePoolListStatus(scopeIdA, step % 2 === 0 ? 'idle' : 'error');
                });
            }
            expect(poolSpy.deliveries).toBe(0);
            expect(projectionsCommits).toBe(0);
            expect(emptyViewCommits).toBe(0);
            expect(lifecycleReadersSpy).toHaveBeenCalledTimes(0);

            // Empty scopes on both probes -> 0 deliveries & 0 commits across BOTH Home A and Home B mutations.
            await screen.update(
                <Harness scopes={emptyScopes} viewServerId={homeBId} viewPoolId={null} />,
            );
            await flushHookEffects({ cycles: 2 });
            expect(latestProjections).toEqual([]);
            expect(poolSpy.activeWholePoolMapSubs).toBe(0);

            poolSpy.resetDeliveries();
            lifecycleReadersSpy.mockClear();
            projectionsCommits = 0;
            emptyViewCommits = 0;
            for (let step = 1; step <= 5; step += 1) {
                await act(async () => {
                    storage.getState().patchMachinePool(
                        makePool(POOL_B_ID, `Empty Scope Beta ${step}`, 20 + step),
                        { sourceServerId: scopeIdB, sourceAccountId: 'account-pool-b' },
                    );
                    storage.getState().setMachinePoolListStatus(scopeIdB, step === 5 || step % 2 === 0 ? 'idle' : 'loading');
                });
            }
            expect(poolSpy.deliveries).toBe(0);
            expect(projectionsCommits).toBe(0);
            expect(emptyViewCommits).toBe(0);
            expect(lifecycleReadersSpy).toHaveBeenCalledTimes(0);

            // 4. Removal & re-seed recovery on Home B.
            await screen.update(
                <Harness scopes={scopesHomeB} viewServerId={homeBId} viewPoolId={null} />,
            );
            await vi.waitFor(() => {
                expect(latestProjections[0]?.pools[0]?.pool.name).toBe('Empty Scope Beta 5');
            }, { timeout: 10_000 });

            projectionsCommits = 0;
            await act(async () => {
                storage.getState().removeMachinePool(POOL_B_ID, {
                    sourceServerId: scopeIdB,
                    sourceAccountId: 'account-pool-b',
                });
            });
            expect(projectionsCommits).toBeGreaterThan(0);
            expect(latestProjections[0]?.pools).toEqual([]);

            poolSpy.resetDeliveries();
            lifecycleReadersSpy.mockClear();
            projectionsCommits = 0;
            for (let step = 1; step <= 5; step += 1) {
                await act(async () => {
                    storage.getState().patchMachinePool(
                        makePool(POOL_A_ID, `Foreign While Cleared ${step}`, 30 + step),
                        { sourceServerId: scopeIdA, sourceAccountId: 'account-pool-a' },
                    );
                });
            }
            expect(poolSpy.deliveries).toBe(0);
            expect(projectionsCommits).toBe(0);
            expect(lifecycleReadersSpy).toHaveBeenCalledTimes(0);

            projectionsCommits = 0;
            await act(async () => {
                storage.getState().patchMachinePool(
                    makePool(POOL_B_ID, 'Recovered Beta Pool', 40),
                    { sourceServerId: scopeIdB, sourceAccountId: 'account-pool-b' },
                );
            });
            expect(projectionsCommits).toBeGreaterThan(0);
            expect(latestProjections[0]?.pools[0]?.pool.name).toBe('Recovered Beta Pool');
        } finally {
            await screen.unmount();
        }
    });
});
