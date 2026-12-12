import * as React from 'react';
import renderer, { act } from 'react-test-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { registerStandardCleanupTarget, standardCleanup, unregisterStandardCleanupTarget } from '@/dev/testkit/cleanup/standardCleanup';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { scopedStorageId } from '@/utils/system/storageScope';

// Transparent passthrough spies on the real upstream subscribe functions so we can verify
// exact 6 x N -> 6 subscription counts and 1 -> 0 detachment without mocking internal logic.
const upstreamSpyState = vi.hoisted(() => ({
    effectiveHomeViewSubscribes: 0,
    effectiveHomeViewUnsubscribes: 0,
    activeServerSubscribes: 0,
    activeServerUnsubscribes: 0,
    serverProfilesSubscribes: 0,
    serverProfilesUnsubscribes: 0,
    usableHomeServerIdsSubscribes: 0,
    usableHomeServerIdsUnsubscribes: 0,
}));

function resetUpstreamSpyCounts(): void {
    upstreamSpyState.effectiveHomeViewSubscribes = 0;
    upstreamSpyState.effectiveHomeViewUnsubscribes = 0;
    upstreamSpyState.activeServerSubscribes = 0;
    upstreamSpyState.activeServerUnsubscribes = 0;
    upstreamSpyState.serverProfilesSubscribes = 0;
    upstreamSpyState.serverProfilesUnsubscribes = 0;
    upstreamSpyState.usableHomeServerIdsSubscribes = 0;
    upstreamSpyState.usableHomeServerIdsUnsubscribes = 0;
}

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

vi.mock('@/sync/domains/server/selection/homeViewSelectionState', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/domains/server/selection/homeViewSelectionState')>();
    return {
        ...actual,
        subscribeEffectiveHomeViewState: (listener: () => void) => {
            upstreamSpyState.effectiveHomeViewSubscribes += 1;
            const stop = actual.subscribeEffectiveHomeViewState(listener);
            let stopped = false;
            return () => {
                if (!stopped) {
                    stopped = true;
                    upstreamSpyState.effectiveHomeViewUnsubscribes += 1;
                }
                stop();
            };
        },
    };
});

vi.mock('@/sync/domains/server/serverRuntime', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/domains/server/serverRuntime')>();
    return {
        ...actual,
        subscribeActiveServer: (listener: Parameters<typeof actual.subscribeActiveServer>[0]) => {
            upstreamSpyState.activeServerSubscribes += 1;
            const stop = actual.subscribeActiveServer(listener);
            let stopped = false;
            return () => {
                if (!stopped) {
                    stopped = true;
                    upstreamSpyState.activeServerUnsubscribes += 1;
                }
                stop();
            };
        },
    };
});

vi.mock('@/sync/domains/server/serverProfiles', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/domains/server/serverProfiles')>();
    return {
        ...actual,
        subscribeServerProfiles: (listener: Parameters<typeof actual.subscribeServerProfiles>[0]) => {
            upstreamSpyState.serverProfilesSubscribes += 1;
            const stop = actual.subscribeServerProfiles(listener);
            let stopped = false;
            return () => {
                if (!stopped) {
                    stopped = true;
                    upstreamSpyState.serverProfilesUnsubscribes += 1;
                }
                stop();
            };
        },
    };
});

vi.mock('@/sync/domains/scope/usableHomeServerIds', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/domains/scope/usableHomeServerIds')>();
    return {
        ...actual,
        subscribeUsableHomeServerIds: (listener: () => void) => {
            upstreamSpyState.usableHomeServerIdsSubscribes += 1;
            const stop = actual.subscribeUsableHomeServerIds(listener);
            let stopped = false;
            return () => {
                if (!stopped) {
                    stopped = true;
                    upstreamSpyState.usableHomeServerIdsUnsubscribes += 1;
                }
                stop();
            };
        },
    };
});

// Persistent web storage harness with a shared Storage prototype so Storage.prototype.getItem
// observes both localStorage and sessionStorage reads, matching PROD_WATERFALL.md instrumentation.
class FakeWebStorage {
    private readonly values: Map<string, string>;

    constructor(values: Map<string, string>) {
        this.values = values;
    }

    getItem(key: string): string | null {
        return this.values.get(key) ?? null;
    }

    setItem(key: string, value: string): void {
        this.values.set(key, String(value));
    }

    removeItem(key: string): void {
        this.values.delete(key);
    }

    clear(): void {
        this.values.clear();
    }
}

const webLocalMap = new Map<string, string>();
const webSessionMap = new Map<string, string>();
const webStorageListeners = new Set<(event: { key: string | null }) => void>();
const webLocalStorage = new FakeWebStorage(webLocalMap);
const webSessionStorage = new FakeWebStorage(webSessionMap);
const webLockTails = new Map<string, Promise<void>>();

function installPersistentWebRuntime(): void {
    vi.stubGlobal('Storage', FakeWebStorage);
    vi.stubGlobal('localStorage', webLocalStorage);
    vi.stubGlobal('sessionStorage', webSessionStorage);
    vi.stubGlobal('window', {
        location: { origin: 'https://app.example.test', hostname: 'app.example.test', href: 'https://app.example.test/' },
        localStorage: webLocalStorage,
        sessionStorage: webSessionStorage,
        addEventListener: (type: string, listener: (event: { key: string | null }) => void) => {
            if (type === 'storage') webStorageListeners.add(listener);
        },
        removeEventListener: (type: string, listener: (event: { key: string | null }) => void) => {
            if (type === 'storage') webStorageListeners.delete(listener);
        },
        dispatchEvent: (event: { type?: string; key?: string | null }) => {
            if (event?.type === 'storage') {
                for (const listener of [...webStorageListeners]) {
                    listener({ key: event.key ?? null });
                }
            }
            return true;
        },
    });
    vi.stubGlobal('document', { getElementById: () => null });
    vi.stubGlobal('navigator', {
        locks: {
            request: <T,>(name: string, callback: () => T | PromiseLike<T>): Promise<T> => {
                const previous = webLockTails.get(name) ?? Promise.resolve();
                const result = previous.then(callback);
                webLockTails.set(name, result.then(() => undefined, () => undefined));
                return result;
            },
        },
    });
}

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const previousScope = process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE;

beforeAll(() => {
    installPersistentWebRuntime();
});

beforeEach(async () => {
    installPersistentWebRuntime();
    webLocalMap.clear();
    webSessionMap.clear();
    process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = `fo5a_shared_${Date.now()}_${Math.random().toString(16).slice(2)}`;
    const { resetServerProfilesRuntimeForTests } = await import('@/sync/domains/server/serverProfiles');
    resetServerProfilesRuntimeForTests();
    await harness.reset();
    const { getStorage } = await import('@/sync/domains/state/storageStore');
    const { settingsDefaults } = await import('@/sync/domains/settings/settings');
    const { useSettingsPreviewStore } = await import('@/sync/store/settingsPreview');
    getStorage().setState({ settings: { ...settingsDefaults }, settingsScope: null });
    useSettingsPreviewStore.setState({ scope: null, account: {} });
    const { updateEffectiveHomeViewState } = await import('@/sync/domains/server/selection/homeViewSelectionState');
    await updateEffectiveHomeViewState(() => ({
        version: 1,
        groups: [],
        activeTargetKind: null,
        activeTargetId: null,
    }), { scope: 'device' });
    resetUpstreamSpyCounts();
});

afterEach(async () => {
    standardCleanup();
    vi.restoreAllMocks();
    const { resetServerProfilesRuntimeForTests } = await import('@/sync/domains/server/serverProfiles');
    resetServerProfilesRuntimeForTests();
    if (previousScope === undefined) delete process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE;
    else process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = previousScope;
});

describe('FO-5a shared selection hub, loadHomeViewState cache, and useActiveServerSnapshot stability', () => {
    it('shares 6 upstream subscriptions across N=50 hooks, cuts Storage.prototype.getItem reads, drops loadHomeViewState JSON.stringify, and returns stable active snapshot', async () => {
        const homeA = await harness.addHome({ name: 'Home A', serverUrl: 'https://fo5a-a.example.test', accountId: 'acc-a' });
        const { readUsableHomeServerIds } = await import('@/sync/domains/scope/usableHomeServerIds');
        await waitForHomeGovernance(() => expect(readUsableHomeServerIds()).toEqual([homeA]));

        const { loadHomeViewState, setServerProfileShareableUrl } = await import('@/sync/domains/server/serverProfiles');
        const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
        const { getStorage } = await import('@/sync/domains/state/storageStore');
        const { useSettingsPreviewStore } = await import('@/sync/store/settingsPreview');
        const { useEffectiveServerSelection } = await import('./useEffectiveServerSelection');
        const { useActiveServerSnapshot } = await import('./useActiveServerSnapshot');

        // Prime steady-state caches before measuring.
        const stableActiveBefore = getActiveServerSnapshot();
        const stableHomeViewBefore = loadHomeViewState();
        expect(stableHomeViewBefore).not.toBeNull();

        const storage = getStorage();
        const storageSubscribeSpy = vi.spyOn(storage, 'subscribe');
        const previewSubscribeSpy = vi.spyOn(useSettingsPreviewStore, 'subscribe');
        const getItemSpy = vi.spyOn(FakeWebStorage.prototype, 'getItem');
        const stringifySpy = vi.spyOn(JSON, 'stringify');

        resetUpstreamSpyCounts();

        const N = 50;
        const latestActives: Array<ReturnType<typeof useActiveServerSnapshot>> = [];
        const latestSelections: Array<ReturnType<typeof useEffectiveServerSelection>> = [];

        function SelectionReader(props: { index: number; tick: number }) {
            void props.tick;
            latestSelections[props.index] = useEffectiveServerSelection();
            return null;
        }

        function ActiveReader(props: { index: number; tick: number }) {
            void props.tick;
            latestActives[props.index] = useActiveServerSnapshot();
            return null;
        }

        function MultiHookTree(props: { count: number; tick: number }) {
            return (
                <>
                    {Array.from({ length: props.count }, (_, index) => (
                        <React.Fragment key={index}>
                            <SelectionReader index={index} tick={props.tick} />
                            <ActiveReader index={index} tick={props.tick} />
                        </React.Fragment>
                    ))}
                </>
            );
        }

        let tree!: renderer.ReactTestRenderer;
        await act(async () => {
            tree = renderer.create(<MultiHookTree count={N} tick={0} />);
        });
        registerStandardCleanupTarget(tree);
        await flushHookEffects();

        const coldMountGetItems = getItemSpy.mock.calls.length;
        const coldMountStringify = stringifySpy.mock.calls.length;

        const subCountsAtMount = {
            effectiveHomeView: upstreamSpyState.effectiveHomeViewSubscribes,
            storage: storageSubscribeSpy.mock.calls.length,
            preview: previewSubscribeSpy.mock.calls.length,
            activeServer: upstreamSpyState.activeServerSubscribes,
            serverProfiles: upstreamSpyState.serverProfilesSubscribes,
            usableHomeServerIds: upstreamSpyState.usableHomeServerIdsSubscribes,
        };
        const directSelectionServerProfiles = subCountsAtMount.serverProfiles - subCountsAtMount.effectiveHomeView;
        const totalSelectionUpstreamSubscribes =
            subCountsAtMount.effectiveHomeView
            + subCountsAtMount.storage
            + subCountsAtMount.preview
            + (subCountsAtMount.activeServer - (subCountsAtMount.activeServer > 1 ? Math.floor(subCountsAtMount.activeServer / 2) : 0))
            + directSelectionServerProfiles
            + subCountsAtMount.usableHomeServerIds;

        // Mount 50 MORE hooks while already subscribed (simulating Session screen mounting after shell chrome).
        getItemSpy.mockClear();
        stringifySpy.mockClear();
        await act(async () => {
            tree.update(<MultiHookTree count={N * 2} tick={1} />);
        });
        await flushHookEffects();
        const warmMount50MoreGetItems = getItemSpy.mock.calls.length;
        const warmMount50MoreStringify = stringifySpy.mock.calls.length;

        // 5 parent re-renders across all 100 selection + 100 active hooks.
        getItemSpy.mockClear();
        stringifySpy.mockClear();
        for (let tick = 2; tick <= 6; tick += 1) {
            await act(async () => {
                tree.update(<MultiHookTree count={N * 2} tick={tick} />);
            });
        }
        const fiveRerendersGetItems = getItemSpy.mock.calls.length;
        const fiveRerendersStringify = stringifySpy.mock.calls.length;

        // 10 unrelated storage/store updates (Account settings + preview store).
        getItemSpy.mockClear();
        stringifySpy.mockClear();
        await act(async () => {
            for (let i = 0; i < 10; i += 1) {
                storage.setState((current) => ({
                    ...current,
                    settings: {
                        ...current.settings,
                        lastUsedAgent: i % 2 === 0 ? 'claude' : 'codex',
                    },
                }));
                useSettingsPreviewStore.setState({
                    scope: null,
                    account: i % 2 === 0 ? {} : { lastUsedAgent: { value: 'claude', owner: Symbol(`preview-${i}`) } },
                });
            }
        });
        const tenUnrelatedStoreUpdatesGetItems = getItemSpy.mock.calls.length;
        const tenUnrelatedStoreUpdatesStringify = stringifySpy.mock.calls.length;

        // 10 upstream serverProfiles notifications that do NOT change selection (metadata updates).
        getItemSpy.mockClear();
        stringifySpy.mockClear();
        for (let i = 0; i < 10; i += 1) {
            await act(async () => {
                await setServerProfileShareableUrl(homeA, `https://share-${i}.example.test`);
            });
        }
        const tenUpstreamNotificationsGetItems = getItemSpy.mock.calls.length;

        // 50 direct steady-state loadHomeViewState() reads.
        getItemSpy.mockClear();
        stringifySpy.mockClear();
        const homeViewReadRefs = Array.from({ length: 50 }, () => loadHomeViewState());
        const fiftyLoadHomeViewStateGetItems = getItemSpy.mock.calls.length;
        const fiftyLoadHomeViewStateStringify = stringifySpy.mock.calls.length;

        // Active snapshot referential identity vs canonical getActiveServerSnapshot().
        const currentCanonicalActive = getActiveServerSnapshot();
        const activeHookResult = latestActives[0];
        const allActivesIdenticalToCanonical = latestActives.slice(0, N * 2).every((snap) => snap === currentCanonicalActive);
        const allSelectionsShareIdentity = new Set(latestSelections.slice(0, N * 2)).size === 1;

        const totalMeasuredGetItems =
            coldMountGetItems
            + warmMount50MoreGetItems
            + fiveRerendersGetItems
            + tenUnrelatedStoreUpdatesGetItems
            + tenUpstreamNotificationsGetItems;

        console.info(
            '[FO5A_COST_METRICS]',
            JSON.stringify({
                N,
                subCountsAtMount,
                coldMountGetItems,
                coldMountStringify,
                warmMount50MoreGetItems,
                warmMount50MoreStringify,
                fiveRerendersGetItems,
                fiveRerendersStringify,
                tenUnrelatedStoreUpdatesGetItems,
                tenUnrelatedStoreUpdatesStringify,
                tenUpstreamNotificationsGetItems,
                totalMeasuredGetItems,
                fiftyLoadHomeViewStateGetItems,
                fiftyLoadHomeViewStateStringify,
                allActivesIdenticalToCanonical,
                allSelectionsShareIdentity,
                stableActiveBeforeMatchesHook: stableActiveBefore.serverId === activeHookResult.serverId,
            }),
        );

        // Unmount all hooks and verify 1 -> 0 cleanup (zero leaked subscriptions).
        unregisterStandardCleanupTarget(tree);
        await act(async () => {
            tree.unmount();
        });

        // 1. Exact upstream subscription count: 6 for useEffectiveServerSelection (not 6 * N) + 1 for useActiveServerSnapshot (not N).
        expect(subCountsAtMount.effectiveHomeView).toBe(1);
        expect(subCountsAtMount.storage).toBe(1);
        expect(subCountsAtMount.preview).toBe(1);
        expect(directSelectionServerProfiles).toBe(1); // total serverProfiles = 2 (1 direct + 1 inside subscribeEffectiveHomeViewState)
        expect(subCountsAtMount.serverProfiles).toBe(2);
        expect(subCountsAtMount.usableHomeServerIds).toBe(1);
        expect(subCountsAtMount.activeServer).toBe(2); // 1 for useEffectiveServerSelection hub + 1 for useActiveServerSnapshot hub
        expect(totalSelectionUpstreamSubscribes).toBe(6);

        // Every upstream subscription detached cleanly on 1 -> 0.
        expect(upstreamSpyState.effectiveHomeViewUnsubscribes).toBe(upstreamSpyState.effectiveHomeViewSubscribes);
        expect(upstreamSpyState.activeServerUnsubscribes).toBe(upstreamSpyState.activeServerSubscribes);
        expect(upstreamSpyState.serverProfilesUnsubscribes).toBe(upstreamSpyState.serverProfilesSubscribes);
        expect(upstreamSpyState.usableHomeServerIdsUnsubscribes).toBe(upstreamSpyState.usableHomeServerIdsSubscribes);

        // 2. O(1) snapshot reads while subscribed: warm mount of 50 more hooks + 5 re-renders = 0 Storage.getItem reads!
        expect(warmMount50MoreGetItems).toBe(0);
        expect(fiveRerendersGetItems).toBe(0);
        expect(tenUnrelatedStoreUpdatesGetItems).toBe(0);

        // 3. Upstream notifications recompute O(1) per event, not O(N): 10 profile updates stay well under O(N=100) blowup.
        expect(tenUpstreamNotificationsGetItems).toBeLessThan(400);

        // 4. loadHomeViewState() performs ZERO JSON.stringify on steady-state reads and preserves object identity.
        expect(fiftyLoadHomeViewStateStringify).toBe(0);
        expect(new Set(homeViewReadRefs).size).toBe(1);

        // 5. useActiveServerSnapshot returns the exact canonical stable object (no { ...snapshot } clone).
        expect(allActivesIdenticalToCanonical).toBe(true);
    });

    it('updates every mounted reader immediately on active server switch', async () => {
        const homeA = await harness.addHome({ name: 'Home A', serverUrl: 'https://switch-a.example.test', accountId: 'acc-a' });
        const homeB = await harness.addHome({ name: 'Home B', serverUrl: 'https://switch-b.example.test', accountId: 'acc-b', active: false });
        const { setActiveServer } = await import('@/sync/domains/server/serverRuntime');
        const { useEffectiveServerSelection, useResolvedActiveServerSelection } = await import('./useEffectiveServerSelection');
        const { useActiveServerSnapshot } = await import('./useActiveServerSnapshot');

        const hook = await renderHook(() => ({
            effective: Array.from({ length: 5 }, () => useEffectiveServerSelection()),
            resolved: Array.from({ length: 5 }, () => useResolvedActiveServerSelection()),
            active: Array.from({ length: 5 }, () => useActiveServerSnapshot()),
        }));

        await waitForHomeGovernance(() => {
            expect(hook.getCurrent().resolved.every((r) => r.activeServerId === homeA)).toBe(true);
            expect(hook.getCurrent().active.every((a) => a.serverId === homeA)).toBe(true);
        });

        await act(async () => {
            await setActiveServer({ serverId: homeB });
        });

        await waitForHomeGovernance(() => {
            expect(hook.getCurrent().resolved.every((r) => r.activeServerId === homeB)).toBe(true);
            expect(hook.getCurrent().active.every((a) => a.serverId === homeB)).toBe(true);
        });
        expect(new Set(hook.getCurrent().effective).size).toBe(1);
        expect(new Set(hook.getCurrent().resolved).size).toBe(1);
        expect(new Set(hook.getCurrent().active).size).toBe(1);
    });

    it('updates every mounted reader immediately on Home view change', async () => {
        const homeA = await harness.addHome({ name: 'Home A', serverUrl: 'https://view-a.example.test', accountId: 'acc-a' });
        const homeB = await harness.addHome({ name: 'Home B', serverUrl: 'https://view-b.example.test', accountId: 'acc-b', active: false });
        const { updateEffectiveHomeViewState } = await import('@/sync/domains/server/selection/homeViewSelectionState');
        const { useEffectiveServerSelection, useResolvedActiveServerSelection } = await import('./useEffectiveServerSelection');

        const hook = await renderHook(() => ({
            effective: Array.from({ length: 5 }, () => useEffectiveServerSelection()),
            resolved: Array.from({ length: 5 }, () => useResolvedActiveServerSelection()),
        }));

        await act(async () => {
            await updateEffectiveHomeViewState(() => ({
                version: 1,
                groups: [{ id: 'grp-both', name: 'Both', serverIds: [homeA, homeB], presentation: 'grouped' }],
                activeTargetKind: 'group',
                activeTargetId: 'grp-both',
            }), { scope: 'device' });
        });

        await waitForHomeGovernance(() => {
            expect(hook.getCurrent().effective.every((e) => e.enabled && e.serverIds.join(',') === `${homeA},${homeB}`)).toBe(true);
            expect(hook.getCurrent().resolved.every((r) => r.activeTarget.kind === 'group' && r.activeTarget.id === 'grp-both')).toBe(true);
        });

        await act(async () => {
            await updateEffectiveHomeViewState((current) => ({
                ...current,
                activeTargetKind: 'server',
                activeTargetId: homeB,
            }), { scope: 'device' });
        });

        await waitForHomeGovernance(() => {
            expect(hook.getCurrent().effective.every((e) => !e.enabled && e.serverIds.join(',') === homeB)).toBe(true);
            expect(hook.getCurrent().resolved.every((r) => r.activeTarget.kind === 'server' && r.activeServerId === homeB)).toBe(true);
        });
    });

    it('updates every mounted reader on a cross-tab window storage event from a second tab', async () => {
        const homeA = await harness.addHome({ name: 'Home A', serverUrl: 'https://tab-a.example.test', accountId: 'acc-a' });
        const homeB = await harness.addHome({ name: 'Home B', serverUrl: 'https://tab-b.example.test', accountId: 'acc-b', active: false });
        const { updateEffectiveHomeViewState } = await import('@/sync/domains/server/selection/homeViewSelectionState');
        await updateEffectiveHomeViewState(() => ({
            version: 1,
            groups: [],
            activeTargetKind: 'server',
            activeTargetId: homeA,
        }), { scope: 'device' });

        const { useEffectiveServerSelection, useResolvedActiveServerSelection } = await import('./useEffectiveServerSelection');
        const { useActiveServerSnapshot } = await import('./useActiveServerSnapshot');

        const hook = await renderHook(() => ({
            effective: Array.from({ length: 4 }, () => useEffectiveServerSelection()),
            resolved: Array.from({ length: 4 }, () => useResolvedActiveServerSelection()),
            active: Array.from({ length: 4 }, () => useActiveServerSnapshot()),
        }));

        await waitForHomeGovernance(() => {
            expect(hook.getCurrent().effective.every((e) => e.serverIds.join(',') === homeA)).toBe(true);
            expect(hook.getCurrent().active.every((a) => a.serverId === homeA)).toBe(true);
        });

        // Simulate Tab 2 writing updated activeServerId + homeViewState directly to localStorage
        // and firing the browser cross-tab `storage` event on window.
        const storageKey = `${scopedStorageId('server-profiles', process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE ?? null)}:server-state-v1`;
        const persisted = JSON.parse(webLocalMap.get(storageKey) ?? '{}') as Record<string, unknown>;
        webLocalMap.set(storageKey, JSON.stringify({
            ...persisted,
            activeServerId: homeB,
            activeServerIdIsExplicit: true,
            homeViewStateInitialized: true,
            homeViewState: {
                version: 1,
                groups: [{ id: 'tab-grp', name: 'Tab Group', serverIds: [homeA, homeB], presentation: 'grouped' }],
                activeTargetKind: 'group',
                activeTargetId: 'tab-grp',
            },
        }));

        await act(async () => {
            window.dispatchEvent({ type: 'storage', key: storageKey } as unknown as Event);
        });

        await waitForHomeGovernance(() => {
            expect(hook.getCurrent().active.every((a) => a.serverId === homeB)).toBe(true);
            expect(hook.getCurrent().effective.every((e) => e.enabled && e.serverIds.join(',') === `${homeA},${homeB}`)).toBe(true);
            expect(hook.getCurrent().resolved.every((r) => r.activeServerId === homeB && r.activeTarget.id === 'tab-grp')).toBe(true);
        });
    });

    it('re-renders only readers whose derived value changed (0 re-renders for unrelated mutations or unchanged projections)', async () => {
        const homeA = await harness.addHome({ name: 'Home A', serverUrl: 'https://sel-a.example.test', accountId: 'acc-a' });
        const homeB = await harness.addHome({ name: 'Home B', serverUrl: 'https://sel-b.example.test', accountId: 'acc-b', active: false });
        const { updateEffectiveHomeViewState } = await import('@/sync/domains/server/selection/homeViewSelectionState');
        await updateEffectiveHomeViewState(() => ({
            version: 1,
            groups: [{ id: 'both', name: 'Both', serverIds: [homeA, homeB], presentation: 'grouped' }],
            activeTargetKind: 'group',
            activeTargetId: 'both',
        }), { scope: 'device' });

        const { setActiveServer } = await import('@/sync/domains/server/serverRuntime');
        const { setServerProfileShareableUrl } = await import('@/sync/domains/server/serverProfiles');
        const { getStorage } = await import('@/sync/domains/state/storageStore');
        const { useEffectiveServerSelection, useResolvedActiveServerSelection } = await import('./useEffectiveServerSelection');
        const { useActiveServerSnapshot } = await import('./useActiveServerSnapshot');

        let effectiveRenders = 0;
        let resolvedRenders = 0;
        let activeRenders = 0;
        let latestEffective: ReturnType<typeof useEffectiveServerSelection> | null = null;
        let latestResolved: ReturnType<typeof useResolvedActiveServerSelection> | null = null;
        let latestActive: ReturnType<typeof useActiveServerSnapshot> | null = null;

        const EffectiveReader = React.memo(function EffectiveReader() {
            effectiveRenders += 1;
            latestEffective = useEffectiveServerSelection();
            return null;
        });
        const ResolvedReader = React.memo(function ResolvedReader() {
            resolvedRenders += 1;
            latestResolved = useResolvedActiveServerSelection();
            return null;
        });
        const ActiveReader = React.memo(function ActiveReader() {
            activeRenders += 1;
            latestActive = useActiveServerSnapshot();
            return null;
        });

        let tree!: renderer.ReactTestRenderer;
        await act(async () => {
            tree = renderer.create(
                <>
                    <EffectiveReader />
                    <ResolvedReader />
                    <ActiveReader />
                </>,
            );
        });
        registerStandardCleanupTarget(tree);
        await flushHookEffects();

        await waitForHomeGovernance(() => {
            expect(latestEffective?.serverIds).toEqual([homeA, homeB]);
            expect(latestResolved?.activeServerId).toBe(homeA);
            expect(latestActive?.serverId).toBe(homeA);
        });

        // 1. Unrelated Account setting + unrelated Home view group edit -> 0 re-renders for effective, resolved, and active.
        const beforeUnrelated = { effectiveRenders, resolvedRenders, activeRenders };
        await act(async () => {
            getStorage().getState().applySettingsLocal({ lastUsedAgent: 'codex' });
            await updateEffectiveHomeViewState((current) => ({
                ...current,
                groups: [
                    ...current.groups,
                    { id: 'unused', name: 'Unused', serverIds: [homeA], presentation: 'grouped' },
                ],
            }), { scope: 'device' });
        });
        expect({ effectiveRenders, resolvedRenders, activeRenders }).toEqual(beforeUnrelated);

        // 2. Profile metadata change that alters activeShareableServerUrl ONLY -> active re-renders, effective/resolved do NOT.
        const beforeShareable = { effectiveRenders, resolvedRenders, activeRenders };
        await act(async () => {
            await setServerProfileShareableUrl(homeA, 'https://public-a.example.test');
        });
        expect(effectiveRenders).toBe(beforeShareable.effectiveRenders);
        expect(resolvedRenders).toBe(beforeShareable.resolvedRenders);
        expect(activeRenders).toBeGreaterThan(beforeShareable.activeRenders);

        // 3. Active server switch within the SAME active multi-server group [homeA, homeB]:
        //    `resolved.activeServerId` and `active.serverId` change (homeA -> homeB),
        //    while `effective` ({ enabled: true, serverIds: [homeA, homeB], presentation: 'grouped' }) is UNCHANGED!
        //    Only resolved + active readers re-render; effective reader has 0 re-renders!
        const beforeSwitchInGroup = { effectiveRenders, resolvedRenders, activeRenders };
        await act(async () => {
            await setActiveServer({ serverId: homeB });
        });
        await waitForHomeGovernance(() => {
            expect(latestResolved?.activeServerId).toBe(homeB);
            expect(latestActive?.serverId).toBe(homeB);
        });
        expect(effectiveRenders).toBe(beforeSwitchInGroup.effectiveRenders);
        expect(resolvedRenders).toBeGreaterThan(beforeSwitchInGroup.resolvedRenders);
        expect(activeRenders).toBeGreaterThan(beforeSwitchInGroup.activeRenders);

        // 4. Home view target change from group `both` to single server `homeB` (activeServerId is ALREADY homeB):
        //    `effective` and `resolved` change, while `active` is UNCHANGED -> 0 re-renders for active reader!
        const beforeViewChange = { effectiveRenders, resolvedRenders, activeRenders };
        await act(async () => {
            await updateEffectiveHomeViewState((current) => ({
                ...current,
                activeTargetKind: 'server',
                activeTargetId: homeB,
            }), { scope: 'device' });
        });
        await waitForHomeGovernance(() => {
            expect(latestEffective?.enabled).toBe(false);
            expect(latestEffective?.serverIds).toEqual([homeB]);
        });
        expect(effectiveRenders).toBeGreaterThan(beforeViewChange.effectiveRenders);
        expect(resolvedRenders).toBeGreaterThan(beforeViewChange.resolvedRenders);
        expect(activeRenders).toBe(beforeViewChange.activeRenders);

        unregisterStandardCleanupTarget(tree);
        await act(async () => {
            tree.unmount();
        });
    });

    it('never serves a stale snapshot after unmount and resetServerProfilesRuntimeForTests()', async () => {
        const homeA = await harness.addHome({ name: 'Home A', serverUrl: 'https://reset-a.example.test', accountId: 'acc-a' });
        const { useEffectiveServerSelection } = await import('./useEffectiveServerSelection');
        const { useActiveServerSnapshot } = await import('./useActiveServerSnapshot');
        const { resetServerProfilesRuntimeForTests } = await import('@/sync/domains/server/serverProfiles');

        const firstHook = await renderHook(() => ({
            selection: useEffectiveServerSelection(),
            active: useActiveServerSnapshot(),
        }));
        await waitForHomeGovernance(() => {
            expect(firstHook.getCurrent().selection.serverIds).toEqual([homeA]);
            expect(firstHook.getCurrent().active.serverId).toBe(homeA);
        });
        await firstHook.unmount();

        // Simulate next test resetting storage & runtime.
        webLocalMap.clear();
        webSessionMap.clear();
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = `fo5a_reset_${Date.now()}_${Math.random().toString(16).slice(2)}`;
        resetServerProfilesRuntimeForTests();
        const homeB = await harness.addHome({ name: 'Home B', serverUrl: 'https://reset-b.example.test', accountId: 'acc-b' });

        const secondHook = await renderHook(() => ({
            selection: useEffectiveServerSelection(),
            active: useActiveServerSnapshot(),
        }));
        await waitForHomeGovernance(() => {
            expect(secondHook.getCurrent().selection.serverIds).toEqual([homeB]);
            expect(secondHook.getCurrent().active.serverId).toBe(homeB);
        });
        await secondHook.unmount();
    });
});
