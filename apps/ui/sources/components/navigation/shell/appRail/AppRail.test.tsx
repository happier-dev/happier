import * as React from 'react';
import { useRouter } from 'expo-router';
import { StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { flushHookEffects, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { readHitFrameReach } from '@/dev/testkit/harness/hitFrameReach';
import { HappierUiPlatformProvider } from '@happier-dev/plugin-ui/environment';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { InboxSummaryProvider } from '@/hooks/inbox/useInboxSummary';
import { stubServerFeaturesFetch } from '@/hooks/server/serverFeaturesTestUtils';
import { useFeatureDecision } from '@/hooks/server/useFeatureDecision';
import { getServerFeaturesSnapshot, resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { getStorage } from '@/sync/domains/state/storage';
import { INBOX_ARTIFACT_KINDS } from '@/sync/domains/artifacts/inboxArtifacts';
import { t } from '@/text';
import { resolveCompactAppDestinations, useActivateAppDestination } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import type { PluginPage } from '@/components/plugins/pages/pluginPages';
import { AppRail, AppRailSurface } from './AppRail';
import { navigationPlacementPatch, StoredNavigationSurfacePlacementsV1Schema } from '@/sync/domains/settings/navigationPlacement';
import { AppShellPeekProvider } from './AppShellPeek';
import { AppRailAccount } from './AppRailAccount';
import { AppRailSlot } from './AppRailSlot';
import { AppSidebarNavigationFoot, AppSidebarNavigationTop, createAppSidebarNavigationModelStore } from './AppSidebarNavigation';
import { APP_RAIL_ITEM_SLOT_PX } from './appRailMetrics';
import { buildAppRailEntries, buildAppRailPlacementItems } from './appRailModel';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock({ styleSheet: { hairlineWidth: 1 } }));
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
// Portal measurement is a platform boundary; DropdownMenu and all placement decisions stay real.
vi.mock('@/components/ui/popover', async (importOriginal) => ({ ...await importOriginal<typeof import('@/components/ui/popover')>(),
    Popover: (props: { children: (layout: { maxHeight: number; maxWidth: number }) => React.ReactNode }) =>
        <>{props.children({ maxHeight: 600, maxWidth: 400 })}</> }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const initialStorageState = getStorage().getState();
afterEach(() => {
    standardCleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    resetServerFeaturesClientForTests();
    getStorage().setState(initialStorageState, true);
});

function entries(unavailable: readonly string[] = []) {
    const pages = ['channels', 'inspector', 'triage'].map((id): PluginPage => ({
        target: { kind: 'app' },
        visible: true,
        id: `plugin:acme.${id}:${id}`, pluginId: `acme.${id}`, descriptorId: id, localId: id,
        label: id, icon: 'note', order: 10,
        disabledReason: unavailable.includes(id) ? 'feature_disabled' : null,
        requestedPlacement: { kind: 'rail' },
        placement: {} as PluginPage['placement'], routePath: `/plugins/acme.${id}/${id}`,
    }));
    return buildAppRailEntries(resolveCompactAppDestinations({
        builtins: { externalSessions: true, search: true, inbox: true, workflows: true, friends: true, bots: true }, pages,
    }));
}

/** Every destination and footer control pinned: a fresh rail starts with only the work essentials. */
function pinAll(all: ReturnType<typeof entries>) {
    return { orderedIds: [], placements: Object.fromEntries(buildAppRailPlacementItems(all, true).map(item => [item.id, 'pinned' as const])) };
}

const layout = (height: number): LayoutChangeEvent => ({
    nativeEvent: { layout: { x: 0, y: 0, width: 56, height } },
} as LayoutChangeEvent);

describe('AppRail measured room', () => {
    // Rail slots are 40 px tall around a 32 px button: a finger's hit area takes half the 8 px gap above and below
    // (and the rail's free width beside it), so two stacked buttons' hit areas meet without overlapping.
    it('splits the gap between stacked rail buttons instead of reaching into the next one', async () => {
        const screen = await renderScreen(<HappierUiPlatformProvider platform={{ platform: 'ios', colorScheme: 'light' }}>
            <InjectedAuthProvider credentials={null}><InboxSummaryProvider><AppRailSurface entries={entries()} activeId={null} onOpen={() => {}}
                renderFooter={item => <View testID={item.id} />} /></InboxSummaryProvider></InjectedAuthProvider>
        </HappierUiPlatformProvider>);
        const reach = readHitFrameReach(screen.findByTestId('app-rail:search')!);
        expect(reach?.top).toBe(4);
        expect(reach?.bottom).toBe(4);
        // Beside it, only as far as the 44 px touch target needs.
        expect(reach?.left).toBe(6);
    });

    it('keeps the existing Inbox dot while its real summary is unknown and removes it only for known empty membership', async () => {
        const store = getStorage();
        store.setState({ isDataReady: false, artifacts: {}, artifactsLoaded: false,
            artifactInventoryKindsLoaded: [], artifactInventoryKindsPartial: [] });
        const screen = await renderScreen(<InjectedAuthProvider credentials={null}><InboxSummaryProvider>
            <AppRailSurface entries={entries()} activeId="inbox" onOpen={() => {}} renderFooter={item => <View testID={item.id} />} />
        </InboxSummaryProvider></InjectedAuthProvider>);
        try {
            const badge = screen.findHostByTestId('app-rail:inbox-badge');
            expect(badge).not.toBeNull();
            expect(badge?.props.children).toBeUndefined();
            await act(async () => { store.setState({ isDataReady: true, artifactInventoryKindsLoaded: INBOX_ARTIFACT_KINDS }); });
            await vi.waitFor(() => expect(screen.findHostByTestId('app-rail:inbox-badge')).toBeNull());
        } finally { await screen.unmount(); }
    });

    it('keeps the mounted Account trigger quiet for unrelated Profile changes and observes its name', async () => {
        const store = getStorage();
        store.setState(state => ({ profile: { ...state.profile, id: 'rail-account', name: 'Ada' } }));
        let commits = 0;
        const screen = await renderScreen(<InjectedAuthProvider credentials={null}>
            <React.Profiler id="rail-account" onRender={() => { commits++; }}><AppRailAccount /></React.Profiler>
        </InjectedAuthProvider>);
        const before = commits;
        for (let tick = 1; tick <= 5; tick++) {
            await act(async () => store.setState(state => ({ profile: { ...state.profile, timestamp: tick } })));
        }
        expect(commits - before).toBe(0);
        await act(async () => store.setState(state => ({ profile: { ...state.profile, name: 'Grace' } })));
        expect(screen.findHostByTestId('app-rail-account')?.props.accessibilityLabel).toContain('Grace');
        await screen.unmount();
    });

    it('explains unavailable built-in destinations through the shared accessible button', async () => {
        const all = entries();
        const screen = await renderScreen(<InjectedAuthProvider credentials={null}><InboxSummaryProvider><AppRailSurface entries={all} activeId={null} onOpen={() => {}}
            preferences={pinAll(all)} renderFooter={item => <View testID={item.id} />} /></InboxSummaryProvider></InjectedAuthProvider>);
        const bots = screen.findHostByTestId('app-rail:bots');
        expect(bots?.props['aria-disabled']).toBe(true);
        const descriptionId = bots?.props['aria-describedby'];
        expect(typeof descriptionId).toBe('string');
        expect(screen.findAll(node => typeof node.type === 'string' && node.props.nativeID === descriptionId
            && node.props.children === t('settingsActions.reasons.notAvailableInThisApp'))).not.toHaveLength(0);
    });

    it('opens unavailable plugin pages from both the rail and its More menu', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const all = entries(['channels', 'inspector']);
        const pinned = pinAll(all);
        const preferences = {
            ...pinned,
            placements: { ...pinned.placements, 'plugin:acme.inspector:inspector': 'overflow' as const },
        };
        function Rail() {
            const open = useActivateAppDestination();
            return <AppRailSurface entries={all} activeId={null} onOpen={open}
                preferences={preferences} renderFooter={item => <View testID={item.id} />} />;
        }
        const router = useRouter();
        vi.mocked(router.navigate).mockClear();
        const screen = await renderScreen(<InjectedAuthProvider credentials={null}><InboxSummaryProvider>
            <Rail />
        </InboxSummaryProvider></InjectedAuthProvider>);
        await screen.pressByTestIdAsync('app-rail:plugin:acme.channels:channels');
        expect.soft(router.navigate).toHaveBeenLastCalledWith('/plugins/acme.channels/channels');

        await screen.pressByTestIdAsync('app-rail-more.trigger');
        await flushHookEffects({ cycles: 1, advanceTimersMs: 0 });
        await screen.pressByTestIdAsync('app-rail-more:plugin:acme.inspector:inspector');
        expect(router.navigate).toHaveBeenLastCalledWith('/plugins/acme.inspector/inspector');
    });

    it('opens an unavailable plugin page from the sidebar navigation row', async () => {
        const all = entries(['channels']);
        function Sidebar() {
            const open = useActivateAppDestination();
            const [store] = React.useState(() => {
                const model = createAppSidebarNavigationModelStore();
                model.set({
                    entries: all, items: buildAppRailPlacementItems(all, false), preferences: pinAll(all),
                    activeId: null, open, customize: () => {}, waitingForPlacement: false,
                    scope: null, arrived: new Set(),
                    arrivalTitles: { deployments: '', monitoring: '', 'app-rail-machines': '' },
                });
                return model;
            });
            return <AppSidebarNavigationTop store={store} />;
        }
        const router = useRouter();
        vi.mocked(router.navigate).mockClear();
        const screen = await renderScreen(<InjectedAuthProvider credentials={null}><InboxSummaryProvider>
            <Sidebar />
        </InboxSummaryProvider></InjectedAuthProvider>);
        await screen.pressByTestIdAsync('app-sidebar-nav:plugin:acme.channels:channels');
        expect(router.navigate).toHaveBeenLastCalledWith('/plugins/acme.channels/channels');
    });

    it('keeps the unavailable destination explanation visible when it is placed in More', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const screen = await renderScreen(<InjectedAuthProvider credentials={null}><InboxSummaryProvider><AppRailSurface entries={entries()} activeId={null} onOpen={() => {}}
            preferences={{ orderedIds: [], placements: { bots: 'overflow' } }}
            renderFooter={item => <View testID={item.id} />} /></InboxSummaryProvider></InjectedAuthProvider>);
        await screen.pressByTestIdAsync('app-rail-more.trigger');
        await flushHookEffects({ cycles: 1, advanceTimersMs: 0 });
        expect(screen.findAll(node => typeof node.type === 'string'
            && node.props.children === t('settingsActions.reasons.notAvailableInThisApp'))).not.toHaveLength(0);
    });

    it('keeps focusable customization reachable with every destination and footer hidden', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const all = entries();
        const items = buildAppRailPlacementItems(all, true);
        const customize = vi.fn();
        const screen = await renderScreen(<InjectedAuthProvider credentials={null}><AppRailSurface entries={all} activeId={null} onOpen={() => {}}
            updatesVisible onCustomize={customize}
            preferences={{ orderedIds: [], placements: Object.fromEntries(items.map(item => [item.id, 'hidden' as const])) }} /></InjectedAuthProvider>);
        const trigger = screen.findHostByTestId('app-rail-more.trigger');
        expect(trigger).not.toBeNull();
        expect(trigger?.props.role).toBe('button');
        expect(trigger?.props.tabIndex).not.toBe(-1);
        expect.soft(trigger?.props['aria-expanded']).toBe(false);
        await screen.pressByTestIdAsync('app-rail-more.trigger');
        await flushHookEffects({ cycles: 1, advanceTimersMs: 0 });
        expect.soft(screen.findHostByTestId('app-rail-more.trigger')?.props['aria-expanded']).toBe(true);
        expect.soft(screen.findAll((node) => typeof node.type === 'string'
            && node.props.children === t('commandPalette.noCommandsFound'))).toHaveLength(0);
        for (const item of items) expect(screen.findHostByTestId(`app-rail-more:${item.id}`)).toBeNull();
        const action = screen.findHostByTestId('app-rail-more.customize');
        expect(action?.props.role).toBe('button');
        expect(action?.props.tabIndex).not.toBe(-1);
        await screen.pressByTestIdAsync('app-rail-more.customize');
        expect(customize).toHaveBeenCalledOnce();
    });

    it('shows every destination in the reported tall rail even if the old plugin area was collapsed', async () => {
        const all = entries();
        const screen = await renderScreen(<InjectedAuthProvider credentials={null}><InboxSummaryProvider><AppRailSurface entries={all} activeId={null} onOpen={() => {}}
            preferences={pinAll(all)} renderFooter={(item) => <View testID={item.id} />} /></InboxSummaryProvider></InjectedAuthProvider>);
        await act(async () => {
            // Report enough room for both pinned Sessions destinations and the existing app and plugin rows.
            screen.findByTestId('app-rail')?.props.onLayout?.(layout(1200));
            screen.findByTestId('app-rail-plugins')?.props.onLayout?.(layout(0));
        });
        for (const entry of [...all.app, ...all.plugins]) {
            expect(screen.findByTestId(`app-rail:${entry.id}`)).not.toBeNull();
        }
        expect(screen.findByTestId('app-rail-more.trigger')).toBeNull();
    });

    it('separates the same icons into Work, Together, Library and plugin bands (owner Q8)', async () => {
        const all = entries();
        const screen = await renderScreen(<InjectedAuthProvider credentials={null}><InboxSummaryProvider><AppRailSurface entries={all} activeId={null} onOpen={() => {}}
            preferences={pinAll(all)} renderFooter={(item) => <View testID={item.id} />} /></InboxSummaryProvider></InjectedAuthProvider>);
        await act(async () => screen.findByTestId('app-rail')?.props.onLayout?.(layout(1200)));
        const entryIds = new Set([...all.app, ...all.plugins].map(entry => entry.id));
        const order: string[] = [];
        const walk = (node: unknown) => {
            if (!node || typeof node !== 'object') return;
            const json = node as { props?: { testID?: unknown }; children?: unknown[] | null };
            // Test-renderer instances: every element in render order, host and composite alike.
            const testID = json.props?.testID;
            if (testID === 'app-rail-band-separator') order.push('|');
            else if (typeof testID === 'string' && testID.startsWith('app-rail:') && entryIds.has(testID.slice('app-rail:'.length))
                && order.at(-1) !== testID.slice('app-rail:'.length)) order.push(testID.slice('app-rail:'.length));
            for (const child of json.children ?? []) walk(child);
        };
        walk(screen.findByTestId('app-rail-destinations'));
        expect(order.join(' ')).toBe([
            'sessions', 'sessionsLibrary browseExistingSessions', 'search inbox projects workflows',
            'friends bots', 'deployments monitoring boards artifacts reviews',
            'plugins plugin:acme.channels:channels plugin:acme.inspector:inspector plugin:acme.triage:triage',
        ].join(' | '));
    });

    it('moves app destinations into More as well when the whole rail is too short', async () => {
        const all = entries();
        const screen = await renderScreen(<InjectedAuthProvider credentials={null}><InboxSummaryProvider><AppRailSurface entries={all} activeId={null} onOpen={() => {}}
            renderFooter={(item) => <View testID={item.id} />} /></InboxSummaryProvider></InjectedAuthProvider>);
        await act(async () => {
            screen.findByTestId('app-rail')?.props.onLayout?.(layout(140));
            screen.findByTestId('app-rail-plugins')?.props.onLayout?.(layout(0));
        });
        const shown = [...all.app, ...all.plugins].filter((entry) => screen.findByTestId(`app-rail:${entry.id}`));
        expect(shown.length).toBeLessThanOrEqual(2);
        expect(screen.findByTestId('app-rail-more.trigger')).not.toBeNull();
    });

    it('keeps More above the Appearance and footer slots on a short rail', async () => {
        const all = entries();
        const screen = await renderScreen(<InjectedAuthProvider credentials={null}><InboxSummaryProvider>
            <AppRailSurface entries={all} activeId={null} onOpen={() => {}} preferences={pinAll(all)} />
        </InboxSummaryProvider></InjectedAuthProvider>);
        try {
            const rail = screen.findHostByTestId('app-rail')!;
            const { paddingTop, paddingBottom } = StyleSheet.flatten(rail.props.style);
            for (const innerHeight of [160, 320, 360]) {
                await act(async () => rail.props.onLayout(layout(innerHeight + paddingTop + paddingBottom)));
                const top = screen.findHostByTestId('app-rail-destinations')!;
                const bottom = screen.findHostByTestId('app-rail-bottom')!;
                const more = screen.findHostByTestId('app-rail-more.trigger')!;
                const theme = screen.findHostByTestId('app-shell-theme-toggle')!;
                expect(top.findAll(node => node === more)).toHaveLength(1);
                expect(bottom.findAll(node => node === theme)).toHaveLength(1);
                const topEnd = top.findAllByType(AppRailSlot).length * APP_RAIL_ITEM_SLOT_PX;
                const bottomStart = innerHeight - bottom.findAllByType(AppRailSlot).length * APP_RAIL_ITEM_SLOT_PX;
                expect(topEnd).toBeLessThanOrEqual(bottomStart);
            }
        } finally { await screen.unmount(); }
    });

    it.each([true, false])('keeps Settings inside the bottom row at its measured width with Appearance visible=%s', async (visible) => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        getStorage().getState().applyLocalSettings({ titleStripThemeToggleVisible: visible });
        const all = entries();
        const items = buildAppRailPlacementItems(all, false);
        const store = createAppSidebarNavigationModelStore();
        store.set({
            entries: all, items, preferences: pinAll(all),
            activeId: null, open: () => {}, customize: () => {}, waitingForPlacement: false,
            scope: null, arrived: new Set(),
            arrivalTitles: { deployments: '', monitoring: '', 'app-rail-machines': '' },
        });
        const screen = await renderScreen(<InjectedAuthProvider credentials={null}><InboxSummaryProvider>
            <AppSidebarNavigationFoot presentation="sidebarBottom" store={store} />
        </InboxSummaryProvider></InjectedAuthProvider>);
        try {
            const measure = async (width: number) => {
                const foot = screen.findByTestId('app-sidebar-nav-foot')!;
                await act(async () => foot.props.onLayout({
                    nativeEvent: { layout: { x: 0, y: 0, width, height: 56 } },
                }));
                const measured = screen.findByTestId('app-sidebar-nav-foot')!;
                const { paddingHorizontal } = StyleSheet.flatten(measured.props.style);
                const occupied = measured.children?.reduce((total, child) => (
                    typeof child === 'string' ? total : total + (StyleSheet.flatten(child.props.style)?.width ?? 0)
                ), 0) ?? 0;
                expect(occupied).toBeLessThanOrEqual(width - 2 * paddingHorizontal);
                expect(screen.findHostByTestId('app-rail:settings')).not.toBeNull();
                return occupied;
            };
            const narrow = await measure(336);
            expect(screen.findHostByTestId('app-rail-more.trigger')).not.toBeNull();
            expect(Boolean(screen.findHostByTestId('app-shell-theme-toggle'))).toBe(visible);
            await screen.pressByTestIdAsync('app-rail-more.trigger');
            await flushHookEffects({ cycles: 1, advanceTimersMs: 0 });
            for (const item of items) {
                const railId = item.kind === 'destination' ? `app-rail:${item.id}` : item.id;
                const target = screen.findHostByTestId(railId) ?? screen.findHostByTestId(`app-rail-more:${item.id}`);
                expect(target, item.id).not.toBeNull();
            }
            expect(await measure(416)).toBeGreaterThan(narrow);
        } finally { await screen.unmount(); }
    });

    it('applies footer and destination placement choices and opens Customize from More', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const all = entries();
        const customize = vi.fn();
        const screen = await renderScreen(<InjectedAuthProvider credentials={null}><InboxSummaryProvider><AppRailSurface entries={all} activeId={null}
            onOpen={() => {}} onCustomize={customize} renderFooter={(item, trigger) => trigger
                ? trigger({ onPress: () => {}, open: false }) : <View testID={item.id} />}
            preferences={{ orderedIds: ['search', 'sessions'], placements: {
                search: 'overflow', 'app-rail-usage': 'overflow', 'app-rail-machines': 'hidden',
            } }} /></InboxSummaryProvider></InjectedAuthProvider>);
        await act(async () => screen.findByTestId('app-rail')?.props.onLayout?.(layout(810)));
        expect(screen.findByTestId('app-rail:search')).toBeNull();
        expect(screen.findByTestId('app-rail-usage')).toBeNull();
        expect(screen.findByTestId('app-rail-machines')).toBeNull();
        await screen.pressByTestIdAsync('app-rail-more.trigger');
        await flushHookEffects({ cycles: 1, advanceTimersMs: 0 });
        expect(screen.findByTestId('app-rail-more:search')).not.toBeNull();
        expect(screen.findByTestId('app-rail-more:app-rail-usage')).not.toBeNull();
        await screen.pressByTestIdAsync('app-rail-more.customize');
        expect(customize).toHaveBeenCalledOnce();
    });

    // U10 D11 / decision 15: More leads with Sessions, carrying the passive count the phone's More reads too, then
    // External sessions.
    it('leads More with Sessions, then External sessions, and puts the passive Sessions count on its row', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        const { SessionsLibraryMenuCount } = await import('@/components/sessions/library/SessionsLibraryMenuCount');
        const screen = await renderScreen(<InjectedAuthProvider credentials={null}><InboxSummaryProvider><AppRailSurface entries={entries()}
            activeId={null} onOpen={() => {}} renderFooter={item => <View testID={item.id} />} /></InboxSummaryProvider></InjectedAuthProvider>);
        await act(async () => screen.findByTestId('app-rail')?.props.onLayout?.(layout(810)));
        await screen.pressByTestIdAsync('app-rail-more.trigger');
        await flushHookEffects({ cycles: 1, advanceTimersMs: 0 });
        const more = screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'app-rail-more')!;
        const ids = (more.props.items as readonly { id: string }[]).map(item => item.id);
        expect(ids.slice(0, 2)).toEqual(['sessionsLibrary', 'browseExistingSessions']);
        const sessions = (more.props.items as readonly { id: string; rightElement?: React.ReactElement }[]).find(item => item.id === 'sessionsLibrary');
        expect(sessions?.rightElement?.type).toBe(SessionsLibraryMenuCount);
    });

    it.each([
        ['app-rail-usage', '/settings/usage', 'settings.usage'],
        ['app-rail-machines', '/machines', 'settings.machines'],
    ])('navigates from the pinned %s icon and its More row', async (id, href, label) => {
        getStorage().setState({ settings: settingsDefaults });
        // A quota-enabled Home exercises the Usage trigger that used to open a popover.
        await stubServerFeaturesFetch({ connectedServicesQuotasEnabled: true });
        await getServerFeaturesSnapshot({ serverId: getActiveServerSnapshot().serverId, force: true });
        const feature = await renderHook(() => useFeatureDecision('connectedServices.quotas'), {
            wrapper: ({ children }) => <InjectedAuthProvider credentials={null}>{children}</InjectedAuthProvider>,
        });
        expect(feature.getCurrent()).toMatchObject({ state: 'enabled' });
        await feature.unmount();
        const renderRail = (placement: 'pinned' | 'overflow') => {
            getStorage().getState().applyLocalSettings({
                navigationSurfacePlacementsV1: StoredNavigationSurfacePlacementsV1Schema.parse(navigationPlacementPatch('appRail', {
                    orderedIds: [],
                    placements: { 'app-rail-usage': 'hidden', 'app-rail-machines': 'hidden',
                        'app-rail-account': 'hidden', [id]: placement },
                })),
            }, { source: 'ui' });
            return renderScreen(
                <InjectedAuthProvider credentials={null}><InboxSummaryProvider>
                    <AppRail />
                </InboxSummaryProvider></InjectedAuthProvider>,
            );
        };
        const router = useRouter();
        vi.mocked(router.navigate).mockClear();
        const pinned = await renderRail('pinned');
        expect(pinned.findHostByTestId(id)?.props).toMatchObject({ role: 'link', accessibilityLabel: label });
        await pinned.pressByTestIdAsync(id);
        expect(router.navigate).toHaveBeenCalledWith(href);
        expect(pinned.findByTestId(`${id}-popover`)).toBeNull();
        await pinned.unmount();

        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        vi.mocked(router.navigate).mockClear();
        const overflow = await renderRail('overflow');
        await overflow.pressByTestIdAsync('app-rail-more.trigger');
        await flushHookEffects({ cycles: 1, advanceTimersMs: 0 });
        await overflow.pressByTestIdAsync(`app-rail-more:${id}`);
        expect(router.navigate).toHaveBeenCalledWith(href);
        expect(overflow.findByTestId(`${id}-popover`)).toBeNull();
        expect(overflow.findByTestId(`app-rail-more:${id}`)).toBeNull();
    });
});

describe('AppRail open destination moves (P03-TAB-SWITCH)', () => {
    it('keeps both destination buttons mounted when the open destination moves, so focus and the press survive', async () => {
        let move: (id: string) => void = () => {};
        function Rail() {
            const [active, setActive] = React.useState('workflows');
            move = setActive;
            // The peek owner follows the open destination, as the shell's does: the open icon stops peeking.
            return <AppShellPeekProvider enabled currentId={active} columnShown>
                <AppRailSurface entries={entries()} activeId={active} onOpen={() => {}} renderFooter={item => <View testID={item.id} />} />
            </AppShellPeekProvider>;
        }
        const screen = await renderScreen(<InjectedAuthProvider credentials={null}><InboxSummaryProvider><Rail /></InboxSummaryProvider></InjectedAuthProvider>);
        try {
            const before = { projects: screen.findHostByTestId('app-rail:projects'), workflows: screen.findHostByTestId('app-rail:workflows') };
            expect(before.projects?.props['aria-pressed']).toBe(false);
            await act(async () => { move('projects'); });
            const after = { projects: screen.findHostByTestId('app-rail:projects'), workflows: screen.findHostByTestId('app-rail:workflows') };
            expect({ pressed: after.projects?.props['aria-pressed'],
                sameProjects: after.projects?.instance === before.projects?.instance,
                sameWorkflows: after.workflows?.instance === before.workflows?.instance })
                .toEqual({ pressed: true, sameProjects: true, sameWorkflows: true });
        } finally { await screen.unmount(); }
    });
});
