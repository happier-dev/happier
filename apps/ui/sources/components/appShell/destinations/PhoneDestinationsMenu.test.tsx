import * as React from 'react';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
// The harness installs the server socket boundary as it loads: import it before any runtime module.
import { installSessionPaneRuntimeTestHarness } from '@/components/sessions/panes/sessionPaneRuntimeTestHarness';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { normalizePluginUiDestinationBindingV1 } from '@happier-dev/protocol/plugins/ui';
import { createSessionListRenderableSessionFixture, createSessionViewerFixture, flushHookEffects, renderScreen } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createModalModuleMock } from '@/dev/testkit/mocks/modal';
import { act } from 'react-test-renderer';
import { storage } from '@/sync/domains/state/storageStore';
import { AppShellPluginUiProjectionValueProvider } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { PluginPageLaunchInputScope } from '@/components/plugins/pages/pluginPageNavigation';
import { EMPTY_PLUGIN_UI_PROJECTION, type PluginUiProjectionModel, type PluginUiSurfacePlacementProjection } from '@/sync/domains/plugins/ui/projection';
import type { PluginPage } from '@/components/plugins/pages/pluginPages';
import { UniversalSearchRuntimeProvider } from '@/components/appShell/search/UniversalSearchRuntimeContext';
import { InboxSummaryProvider } from '@/hooks/inbox/useInboxSummary';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { t } from '@/text';
import { NavigationSurfacePlacementsV1Schema, type NavigationSurfacePlacementsV1 } from '@/sync/domains/settings/navigationPlacement';
import type { NavigationPlacementItem } from '@/components/ui/navigation/NavigationPlacementCustomizer';

const routeState = vi.hoisted(() => ({ push: vi.fn(), pathname: '/' }));
const openUniversalSearch = vi.hoisted(() => vi.fn());
const mainTabPress = vi.hoisted(() => vi.fn());
const surfaceState = vi.hoisted(() => ({
    platformOS: 'web' as 'web' | 'ios' | 'android',
    isTablet: false,
    windowWidth: 390,
}));
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({
        pathname: () => routeState.pathname,
        router: { push: (href: unknown) => routeState.push(href), navigate: (href: unknown) => routeState.push(href) },
    }).module;
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    const dimensions = () => ({ width: surfaceState.isTablet ? 840 : surfaceState.windowWidth, height: 900, scale: 1, fontScale: 1 });
    return createReactNativeWebMock({
        Platform: {
            get OS() { return surfaceState.platformOS; },
            get isPad() { return surfaceState.isTablet; },
            select: <T,>(choices: { web?: T; default?: T; native?: T; ios?: T; android?: T }) => (
                surfaceState.platformOS === 'web' ? choices.web ?? choices.default
                    : choices[surfaceState.platformOS] ?? choices.native ?? choices.default
            ),
        },
        useWindowDimensions: dimensions,
        Dimensions: { get: dimensions },
    });
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async (importOriginal) => {
    const original = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
    const { createFrontDoorActionExecuteForVitest } = await import('@/dev/testkit/harness/frontDoorActionExecutorBoundary');
    return { ...original, createFrontDoorActionExecute: createFrontDoorActionExecuteForVitest(original) };
});
// Set the platform before the runtime harness restores the Account into its credential backend.
beforeEach(() => { surfaceState.platformOS = 'web'; });
// The Home's real feature answer, through the transport boundary: Search and Bots are catalog destinations only when it enables them.
const runtime = installSessionPaneRuntimeTestHarness({
    scopeId: 'app',
    features: () => createRootLayoutFeaturesResponse({ features: { search: { enabled: true }, bots: { enabled: true } } }),
});
let projection: PluginUiProjectionModel;

function placement(localId: string, container: 'appPage' | 'rightSidebarTab',
    extra: Partial<Pick<PluginPage, 'requestedPlacement' | 'disabledReason' | 'badge'>> = {}): PluginUiSurfacePlacementProjection {
    const pluginId = container === 'rightSidebarTab' ? 'acme.review' : `acme.${localId}`;
    const binding = normalizePluginUiDestinationBindingV1({
        pluginId, destinationId: localId, rendererId: localId, container, target: { kind: 'app' },
    });
    if (!binding) throw new Error('invalid destination fixture');
    return {
        id: `surfacePlacement:${pluginId}:${localId}`, pluginId, occurrenceId: `${pluginId}-occurrence`,
        contributionKind: 'surfacePlacement', descriptorId: localId, binding, target: { kind: 'app' },
        renderer: { kind: 'host', rendererId: localId },
        display: { developerFallback: localId, ...(extra.requestedPlacement ? { placement: extra.requestedPlacement } : {}),
            ...(extra.badge ? { badge: extra.badge } : {}) },
        availability: extra.disabledReason
            ? { state: 'disabled', reason: extra.disabledReason, diagnostics: [] }
            : { state: 'available', reason: 'available', diagnostics: [] },
        headerActions: [],
        ...(container === 'rightSidebarTab' ? { rightSidebar: { tabId: localId, scopes: ['app'] } } : {}),
    };
}
function page(localId: string, extra: Partial<Pick<PluginPage, 'requestedPlacement' | 'disabledReason' | 'badge'>> = {}) {
    return placement(localId, 'appPage', extra);
}
const RAIL = { requestedPlacement: { kind: 'rail' } } as const;
const reviewTab = placement('review-panel', 'rightSidebarTab', RAIL);

function setCatalog(input: Readonly<{
    pages?: readonly PluginUiSurfacePlacementProjection[];
    externalSessions?: boolean;
    tabs?: readonly PluginUiSurfacePlacementProjection[];
    navigationPlacements?: NavigationSurfacePlacementsV1;
}>) {
    const placements = [...(input.pages ?? []), ...(input.tabs ?? [])];
    projection = { ...EMPTY_PLUGIN_UI_PROJECTION, generation: 1,
        surfacePlacementsById: Object.fromEntries(placements.map(entry => [entry.id, entry])) };
    storage.setState({
        settings: { ...storage.getState().settings,
            featureToggles: { ...storage.getState().settings.featureToggles, 'sessions.direct': input.externalSessions ?? true } },
        localSettings: { ...storage.getState().localSettings,
            navigationSurfacePlacementsV1: NavigationSurfacePlacementsV1Schema.parse(input.navigationPlacements ?? {}) },
    });
}
function PluginPages({ children }: React.PropsWithChildren) {
    // The shell follows the Account it shows; one captured before the Home settles lists nothing.
    const accountLifetime = useActiveServerAccountScopeLifetime();
    return <AppShellPluginUiProjectionValueProvider value={{
        pluginUiProjection: projection, pluginBrowserProjection: null, phase: 'current',
        interactionEnabled: true, machineId: null, serverId: runtime.serverId, platform: surfaceState.platformOS,
        accountLifetime, clientExecutableActivation: { status: 'ready' }, reloadClientExecutables: () => {},
        reloadConnectedAccountProjection: () => {},
    }}><PluginPageLaunchInputScope target={{ kind: 'app' }} pluginUiProjection={projection}>
        <InboxSummaryProvider><UniversalSearchRuntimeProvider value={{ open: openUniversalSearch, buildCommands: () => [] }}>
            {children}
        </UniversalSearchRuntimeProvider></InboxSummaryProvider>
    </PluginPageLaunchInputScope></AppShellPluginUiProjectionValueProvider>;
}
function Wrapper({ children }: React.PropsWithChildren) {
    return <runtime.Wrapper><PluginPages>{children}</PluginPages></runtime.Wrapper>;
}
async function render(element: React.ReactElement) {
    const screen = await renderScreen(element, { wrapper: Wrapper });
    await flushHookEffects();
    return screen;
}
type Screen = Awaited<ReturnType<typeof renderScreen>>;
const menuOf = (screen: Screen) => screen.findByType(DropdownMenu);
const items = (screen: Screen): readonly DropdownMenuItem[] => menuOf(screen).props.items;
const groups = (screen: Screen) => {
    const byCategory: Record<string, string[]> = {};
    for (const item of items(screen)) (byCategory[item.category ?? ''] ??= []).push(String(item.testID));
    return byCategory;
};
const itemFor = (screen: Screen, testID: string) => items(screen).find(item => item.testID === testID);
async function select(screen: Screen, testID: string) {
    const item = itemFor(screen, testID);
    if (!item) throw new Error(`Expected the ${testID} item`);
    await act(async () => { menuOf(screen).props.onSelect(item.id); });
}
async function renderMenu() {
    const { PhoneMainAppTabBar, usePhoneDestinationsMore } = await import('./PhoneDestinationsMenu');
    // Native UIKit keeps its own bar; this public hook supplies the same More menu.
    function NativeMore() {
        return usePhoneDestinationsMore({ native: true }).menu;
    }
    return render(surfaceState.platformOS === 'web'
        ? <PhoneMainAppTabBar activeTab="sessions" onTabPress={mainTabPress} />
        : <NativeMore />);
}

describe('PhoneDestinationsMenu', () => {
    beforeEach(() => {
        routeState.push.mockReset();
        routeState.pathname = '/';
        surfaceState.windowWidth = 390;
        openUniversalSearch.mockReset();
        surfaceState.isTablet = false;
        setCatalog({ pages: [page('notes', { requestedPlacement: { kind: 'column', column: 'sessions' } })] });
    });

    it('preserves Bots attention and static plugin badges when placed on the native bar', async () => {
        surfaceState.platformOS = 'ios';
        setCatalog({ pages: [page('notes', { ...RAIL, badge: { label: 'Ready', tone: 'success' } })],
            navigationPlacements: { phoneLauncher: { orderedIds: [], placements: { bots: 'pinned', 'plugin:acme.notes:notes': 'pinned' } } } });
        const bot = createSessionListRenderableSessionFixture({ id: 'needs-person',
            metadata: { path: '/repo', bot: { kind: 'bot' } },
            hasPendingPermissionRequests: true, pendingRequestObservedAt: Date.now(),
            viewer: createSessionViewerFixture({ attention: { needsAttention: true,
                reasons: ['permission_required'], primary: 'permission_required', presentation: 'full' } }),
        });
        storage.setState({ sessionListBotRowsByServerId: { [runtime.serverId]: { [bot.id]: bot } } });
        const { SystemMobileBottomChrome } = await import('@/components/navigation/mobile/chrome/SystemMobileBottomChrome');
        const { SystemTabBar } = await import('@/components/navigation/mobile/chrome/SystemTabBar');
        const screen = await render(<SystemMobileBottomChrome hidden={false} model={{ kind: 'mainAppTabs',
            props: { activeTab: 'sessions', onTabPress: () => {} } }} />);
        const nativeItems = () => screen.findByType(SystemTabBar).props.items;
        expect(nativeItems().find((item: { id: string }) => item.id === 'bots')).toMatchObject({ badge: '' });
        expect(nativeItems().find((item: { id: string }) => item.id === 'plugin:acme.notes:notes')).toMatchObject({ badge: 'Ready' });
        await act(async () => storage.setState({ sessionListBotRowsByServerId: {} }));
        expect(nativeItems().find((item: { id: string }) => item.id === 'bots').badge).toBeUndefined();
    });

    it('offers only moves that the phone bar can show when customizing its order', async () => {
        const localStorage = typeof window === 'undefined' ? globalThis.localStorage : window.localStorage ?? globalThis.localStorage;
        vi.stubGlobal('window', { localStorage, location: { pathname: '/', search: '', hash: '' },
            addEventListener: () => {}, removeEventListener: () => {} });
        onTestFinished(() => { vi.unstubAllGlobals(); });
        const first = 'plugin:acme.first:first';
        const second = 'plugin:acme.second:second';
        const preferences = { orderedIds: ['tab:sessions', 'tab:projects', first, second],
            placements: { [first]: 'pinned' as const, [second]: 'pinned' as const } };
        setCatalog({ pages: [page('first', RAIL), page('second', RAIL)],
            navigationPlacements: { phoneLauncher: preferences } });
        const { Modal } = await import('@/modal');
        const { module: modal } = createModalModuleMock({ renderCustomModals: true });
        const show = vi.spyOn(Modal, 'show').mockImplementation(modal.Modal.show);
        onTestFinished(() => { show.mockRestore(); });
        const menu = await renderMenu();
        await select(menu, 'phone-launcher-customize');
        await vi.waitFor(() => expect(show).toHaveBeenCalled());
        const { NavigationPlacementCustomizer } = await import('@/components/ui/navigation/NavigationPlacementCustomizer');
        const { CockpitTabBar } = await import('@/components/navigation/mobile/chrome/bars/CockpitTabBar');
        const shown = show.mock.calls.at(-1)?.[0];
        expect(shown?.component).toBe(NavigationPlacementCustomizer);
        const { useSettingActionWriter } = await import('@/components/settings/catalog/useSettingActionWriter');
        const { View } = await import('react-native');
        function AccountReady() {
            const writer = useSettingActionWriter();
            return <View testID="phone-placement-account-ready" accessibilityState={{ busy: !writer.ready }} />;
        }
        const screen = await render(<><modal.ModalProvider /><AccountReady /></>);
        const placementItems: readonly NavigationPlacementItem[] = screen.findByType(NavigationPlacementCustomizer).props.items;
        await vi.waitFor(() => expect(screen.findHostByTestId('phone-placement-account-ready')?.props.accessibilityState.busy).toBe(false));
        const pinnedOrder = () => (menu.findByType(CockpitTabBar).props.tabs as readonly { id: string }[])
            .map(tab => tab.id).filter(id => id === first || id === second);
        expect(pinnedOrder()).toEqual([first, second]);
        vi.useFakeTimers();
        try {
            await screen.pressByTestIdAsync(`phone-launcher-customizer.move:${second}`);
            await act(async () => { await vi.runOnlyPendingTimersAsync(); });
        } finally {
            vi.useRealTimers();
        }
        const move = screen.findAllByType(DropdownMenu).find(node => node.props.open === true);
        if (!move) throw new Error('Expected the pinned destination Move menu');
        const available = (move.props.items as readonly DropdownMenuItem[]).filter(item => !item.disabled);
        const above = (id: string) => {
            const item = placementItems.find(item => item.id === id);
            if (!item) throw new Error(`Missing placement for ${id}`);
            return t('entityDragDrop.preview.moveAbove', { target: item.title });
        };
        expect.soft(available.map(item => item.title)).not.toContain(above('tab:sessions'));
        const allowed = available.find(item => item.title === above(first));
        if (!allowed) throw new Error('Expected the same-group move to be available');
        const savedOrder = () => storage.getState().localSettings.navigationSurfacePlacementsV1.phoneLauncher?.orderedIds
            .filter(id => id === first || id === second);
        await act(async () => { move.props.onSelect(allowed.id); });
        await vi.waitFor(() => {
            expect(savedOrder()).toEqual([second, first]);
            expect(pinnedOrder()).toEqual([second, first]);
        }, { timeout: 15_000 });
    });

    // The trigger is the tab bar's last slot, named More, so the menu rises from it and ends at its edge.
    it('is the tab bar More: named More and rising from its slot', async () => {
        const screen = await renderMenu();
        expect(screen.findByTestId('phone-launcher-button')!.props.accessibilityLabel).toBe(t('common.more'));
        expect(menuOf(screen).props.placement).toBe('top');
        expect(menuOf(screen).props.popoverAnchorAlign).toBe('end');
    });

    // Lab first-open final-1212, third phone (owner 12-30): the open More is a sheet over the dimmed page, under half
    // its height, and More is the one marked control of the bar.
    it('opens over a dimmed page as the marked control, scrolling its own list', async () => {
        const { TabBarSelectionPill } = await import('@/components/ui/navigation/TabBarSelectionPill');
        const screen = await renderMenu();
        const marked = (testID: string) => screen.findByTestId(testID)!.findAllByType(TabBarSelectionPill).length;
        expect({ veil: screen.findByTestId('phone-more-veil'), more: marked('phone-launcher-button'), tab: marked('tabbar-tab-sessions') })
            .toEqual({ veil: null, more: 0, tab: 1 });
        await act(async () => { menuOf(screen).props.onOpenChange(true); });
        expect(screen.findByTestId('phone-more-veil')).not.toBeNull();
        expect({ more: marked('phone-launcher-button'), tab: marked('tabbar-tab-sessions') }).toEqual({ more: 1, tab: 0 });
        // The open page is still announced as the selected tab: More only shows as open.
        expect(screen.findHostByTestId('tabbar-tab-sessions')?.props['aria-selected']).toBe(true);
        expect(menuOf(screen).props.maxHeightCap).toBeLessThan(900 / 2);
        await act(async () => { menuOf(screen).props.onOpenChange(false); });
        expect(screen.findByTestId('phone-more-veil')).toBeNull();
        expect({ more: marked('phone-launcher-button'), tab: marked('tabbar-tab-sessions') }).toEqual({ more: 0, tab: 1 });
    });

    it("leads with decision 15's More order and keeps plugin destinations under the hairline, then Customize", async () => {
        setCatalog({
            // `quiet` asks for no placement: contextual (owner Q3), so it waits in Customize, not here.
            pages: [page('log', { requestedPlacement: { kind: 'column', column: 'sessions' } }), page('board', RAIL), page('quiet')],
            tabs: [reviewTab],
        });
        const menu = await renderMenu();
        // Pinned holds the bar's own tabs here (nothing else is pinned); the rest of More is unchanged.
        const { onBar, ...sections } = groups(menu);
        expect(onBar?.every(id => id.startsWith('phone-launcher-main:'))).toBe(true);
        expect(sections).toEqual({
            // Home leads the one list, then Search in its existing role, then decision 15's order: Sessions, External sessions,
            // Reviews, Boards, Machines and Settings. A phone has no rail, so Machines is an ordinary row.
            // The rest follow in catalog order; every destination stays in More until the person places it on Bar.
            more: [
                'phone-launcher-home',
                'sessions-search-all-button',
                'compact-app-destination:sessionsLibrary',
                'external-sessions-browse-button',
                'compact-app-destination:reviews',
                'compact-app-destination:boards',
                'compact-app-destination:machines',
                'compact-app-destination:settings',
                'compact-app-destination:friends',
                'compact-app-destination:bots',
                'compact-app-destination:deployments',
                'compact-app-destination:monitoring',
                'compact-app-destination:artifacts',
                'compact-app-destination:plugin:acme.log:log',
                'compact-app-destination:plugins',
                'compact-app-destination:plugin:acme.board:board',
                'compact-app-destination:rightSidebarTab:plugin:acme.review:review-panel',
            ],
            customize: ['phone-launcher-customize'],
            recovery: ['plugin-app-pages-menu'],
        });
        expect(menuOf(menu).props.separateCategories).toBe(true);
    });

    // UI refinements 11-07: every bar's held tab opens the one placement menu; a fixed tab can only Customize.
    it('opens the placement menu from a held destination on the bar, and bar-or-More from a main tab', async () => {
        surfaceState.platformOS = 'web';
        // An open web popover listens for window resizes; this suite has no DOM.
        vi.stubGlobal('window', { location: { pathname: '/', search: '', hash: '' }, addEventListener: () => {}, removeEventListener: () => {} });
        onTestFinished(() => { vi.unstubAllGlobals(); });
        setCatalog({ pages: [], navigationPlacements: { phoneLauncher: { orderedIds: [], placements: { artifacts: 'pinned' } } } });
        const screen = await renderMenu();
        const tabMenu = () => screen.findAllByType(DropdownMenu).find(menu => menu.props.testID === 'phone-launcher-tab-menu');
        await act(async () => { screen.findHostByTestId('tabbar-tab-artifacts')?.props.onLongPress(); });
        expect(tabMenu()?.props.items.map((item: { id: string }) => item.id)).toEqual(['pinned', 'overflow', 'hidden', 'customize']);
        await act(async () => { tabMenu()?.props.onOpenChange(false); });
        await act(async () => { screen.findHostByTestId('tabbar-tab-sessions')?.props.onLongPress(); });
        // A main tab moves between the bar and More; it is never hidden.
        expect(tabMenu()?.props.items.map((item: { id: string }) => item.id)).toEqual(['pinned', 'overflow', 'customize']);
    });

    it('releases the tab placement menu’s Bot clock subscription when the menu closes', async () => {
        vi.stubGlobal('window', { location: { pathname: '/', search: '', hash: '' }, addEventListener: () => {}, removeEventListener: () => {} });
        onTestFinished(() => { vi.unstubAllGlobals(); });
        const { sessionListRuntimeClock: clock } = await import('@/hooks/session/sessionListRuntimeClock');
        const subscribe = clock.subscribeWake;
        const activeTokens = new Set<object>();
        const subscriptions = vi.spyOn(clock, 'subscribeWake').mockImplementation((token, listener) => {
            const stop = subscribe(token, listener);
            activeTokens.add(token);
            return () => { activeTokens.delete(token); stop(); };
        });
        onTestFinished(() => subscriptions.mockRestore());

        const screen = await renderMenu();
        const settledTokens = new Set(activeTokens);
        await act(async () => { screen.findHostByTestId('tabbar-tab-sessions')!.props.onLongPress(); });
        const tabMenu = () => screen.findAllByType(DropdownMenu).find(menu => menu.props.testID === 'phone-launcher-tab-menu');
        expect(tabMenu()?.props.open).toBe(true);
        const menuTokens = [...activeTokens].filter(token => !settledTokens.has(token));
        expect(menuTokens).toHaveLength(1);
        await act(async () => { tabMenu()!.props.onOpenChange(false); });
        expect(tabMenu()?.props.open ?? false).toBe(false);
        expect(activeTokens.has(menuTokens[0]!)).toBe(false);
    });

    it("honours the launcher's own placements, never the desktop rail's", async () => {
        surfaceState.platformOS = 'web';
        setCatalog({
            pages: [page('board')],
            navigationPlacements: {
                phoneLauncher: { orderedIds: [], placements: { 'plugin:acme.board:board': 'pinned', boards: 'hidden', artifacts: 'overflow' } },
                appRail: { orderedIds: [], placements: { friends: 'hidden' } },
            },
        });
        const menu = await renderMenu();
        const { more = [] } = groups(menu);
        expect(menu.findHostByTestId('tabbar-tab-plugin:acme.board:board')).not.toBeNull();
        expect(more).not.toContain('compact-app-destination:plugin:acme.board:board');
        expect(more).toContain('compact-app-destination:friends');
        expect(more).toContain('compact-app-destination:artifacts');
        expect(more).not.toContain('compact-app-destination:boards');
    });

    // Owner 11-10: after pinning, More still reaches what is on the bar, last, under "Pinned", to open or unpin.
    it('lists what is on the bar last, under Pinned, each with its pin to take it off', async () => {
        vi.stubGlobal('window', { location: { pathname: '/', search: '', hash: '' }, addEventListener: () => {}, removeEventListener: () => {} });
        onTestFinished(() => { vi.unstubAllGlobals(); });
        setCatalog({ pages: [], navigationPlacements: { phoneLauncher: { orderedIds: [], placements: { artifacts: 'pinned' } } } });
        const menu = await renderMenu();
        const sections = groups(menu);
        expect(Object.keys(sections)).toEqual(['more', 'onBar', 'customize']);
        // The bar's own tabs lead Pinned (open only: they are the fixed tabs), then what the person pinned.
        expect(sections.onBar?.[0]).toBe('phone-launcher-main:sessions');
        expect(sections.onBar?.at(-1)).toBe('compact-app-destination:artifacts');
        expect(sections.more).not.toContain('compact-app-destination:artifacts');
        expect(menuOf(menu).props.categoryTitles).toEqual({ onBar: t('phoneNav.bar.pinnedSection') });
        await act(async () => { menuOf(menu).props.onOpenChange(true); });
        expect(menu.findHostByTestId('phone-launcher-pin:artifacts')?.props.accessibilityState?.checked).toBe(true);
        expect(menu.findHostByTestId('phone-launcher-pin:friends')?.props.accessibilityState?.checked).toBe(false);
        // The bar's own tabs are placements like any other: their pin takes them off the bar (owner 11-10).
        expect(menu.findHostByTestId('phone-launcher-pin:tab:sessions')?.props.accessibilityState?.checked).toBe(true);
        await select(menu, 'compact-app-destination:artifacts');
        expect(routeState.push).toHaveBeenLastCalledWith('/artifacts');
        mainTabPress.mockReset();
        await select(menu, 'phone-launcher-main:sessions');
        expect(mainTabPress).toHaveBeenCalledWith('sessions');
    });

    it('takes a main tab off the bar into More, where it still opens', async () => {
        setCatalog({ pages: [], navigationPlacements: { phoneLauncher: { orderedIds: [], placements: { 'tab:projects': 'overflow' } } } });
        const menu = await renderMenu();
        expect(menu.findHostByTestId('tabbar-tab-projects')).toBeNull();
        expect(menu.findHostByTestId('tabbar-tab-sessions')).not.toBeNull();
        expect(groups(menu).more).toContain('phone-launcher-main:projects');
        expect(groups(menu).onBar).not.toContain('phone-launcher-main:projects');
        mainTabPress.mockReset();
        await select(menu, 'phone-launcher-main:projects');
        expect(mainTabPress).toHaveBeenCalledWith('projects');
    });

    it('rides an open main tab from More on the bar just before More, after the kept destinations (owner 11-10)', async () => {
        // One visitor rule for every phone bar: the open item that is not on the bar rides it last, never its
        // old home slot (device 11-11: unpinned Projects came back second).
        setCatalog({ pages: [], navigationPlacements: { phoneLauncher: { orderedIds: [], placements: {
            'tab:projects': 'overflow', artifacts: 'pinned',
        } } } });
        const { PhoneMainAppTabBar } = await import('./PhoneDestinationsMenu');
        const { CockpitTabBar } = await import('@/components/navigation/mobile/chrome/bars/CockpitTabBar');
        const bar = await render(<PhoneMainAppTabBar activeTab="projects" onTabPress={mainTabPress} />);
        const ids = (bar.findByType(CockpitTabBar as React.ComponentType).props.tabs as readonly { id: string }[]).map(tab => tab.id);
        expect(ids).toEqual(['sessions', 'inbox', 'workflows', 'artifacts', 'projects']);
    });

    it('shows the open destination from More on the bar just before More, which stays More', async () => {
        routeState.pathname = '/artifacts';
        setCatalog({ pages: [] });
        const menu = await renderMenu();
        expect(menu.findHostByTestId('tabbar-tab-artifacts')).not.toBeNull();
        expect(menu.findByTestId('phone-launcher-button')!.props.accessibilityLabel).toBe(t('common.more'));
        expect(groups(menu).more).toContain('compact-app-destination:artifacts');
    });

    it.each([
        { surface: 'phone', os: 'ios' },
        { surface: 'phone', os: 'android' },
        { surface: 'column', os: 'web' },
    ] as const)('recovers hidden and unavailable plugin pages through $surface on $os without rewriting placement or guessing routes', async ({ surface, os }) => {
        surfaceState.platformOS = os;
        const preferences = {
            phoneLauncher: { orderedIds: [], placements: { 'plugin:acme.notes:notes': 'hidden' as const } },
        };
        setCatalog({
            pages: [page('notes', { requestedPlacement: { kind: 'column', column: 'sessions' } }),
                page('offline', { disabledReason: 'feature_disabled' })],
            tabs: [reviewTab],
            navigationPlacements: preferences,
        });
        const { PluginsNavigationColumn } = await import('@/components/settings/plugins/PluginsNavigationColumn');
        const menu = surface === 'phone' ? await renderMenu() : await render(<PluginsNavigationColumn />);
        const recoveryMenu = () => surface === 'phone' ? menuOf(menu)
            : menu.findAllByType(DropdownMenu).find(node => node.props.testID === 'plugins-column:pages')!;
        if (surface === 'phone') expect(itemFor(menu, 'compact-app-destination:plugin:acme.notes:notes')).toBeUndefined();
        const recoveryItems = surface === 'phone' ? itemFor(menu, 'plugin-app-pages-menu')?.submenu?.items
            : recoveryMenu().props.items as readonly DropdownMenuItem[];
        expect(recoveryItems?.map(item => item.id)).toEqual([
            'plugin:acme.notes:notes', 'plugin:acme.offline:offline',
        ]);
        expect(recoveryItems?.find(item => item.id === 'plugin:acme.offline:offline')?.disabled).not.toBe(true);
        await act(async () => { recoveryMenu().props.onSelect('plugin:acme.offline:offline'); });
        await act(async () => { recoveryMenu().props.onSelect('plugin:acme.notes:notes'); });
        expect(routeState.push.mock.calls.map(([href]) => href)).toEqual([
            '/plugins/acme.offline/offline', '/plugins/acme.notes/notes',
        ]);
        if (surface === 'phone') expect(itemFor(menu, 'compact-app-destination:rightSidebarTab:plugin:acme.review:review-panel')?.disabled).toBe(false);
        expect(storage.getState().localSettings.navigationSurfacePlacementsV1).toEqual(
            NavigationSurfacePlacementsV1Schema.parse(preferences),
        );
    });

    it('announces when the Plugins column App Pages menu opens and closes', async () => {
        surfaceState.platformOS = 'web';
        vi.stubGlobal('window', { location: { pathname: '/', search: '', hash: '' }, addEventListener: () => {}, removeEventListener: () => {} });
        onTestFinished(() => { vi.unstubAllGlobals(); });
        setCatalog({ pages: [page('notes', RAIL)] });
        const { PluginsNavigationColumn } = await import('@/components/settings/plugins/PluginsNavigationColumn');
        const screen = await render(<PluginsNavigationColumn />);
        const id = 'plugins-column:pages.trigger';
        const isExpanded = () => {
            const trigger = screen.findHostByTestId(id);
            expect(trigger).not.toBeNull();
            return trigger?.props['aria-expanded'] ?? trigger?.props.accessibilityState?.expanded;
        };
        expect(isExpanded()).toBe(false);
        vi.useFakeTimers();
        try {
            await screen.pressByTestIdAsync(id);
            await act(async () => { await vi.runOnlyPendingTimersAsync(); });
        } finally {
            vi.useRealTimers();
        }
        expect(isExpanded()).toBe(true);
        await screen.pressByTestIdAsync(id);
        expect(isExpanded()).toBe(false);
    });

    it('opens unavailable plugin pages from the pinned tab and from More', async () => {
        surfaceState.platformOS = 'web';
        setCatalog({
            pages: [page('pinned', { ...RAIL, disabledReason: 'feature_disabled' }), page('later', { ...RAIL, disabledReason: 'feature_disabled' })],
            navigationPlacements: { phoneLauncher: { orderedIds: [], placements: { 'plugin:acme.pinned:pinned': 'pinned' } } },
        });
        const menu = await renderMenu();
        const pinned = menu.findHostByTestId('tabbar-tab-plugin:acme.pinned:pinned');
        expect(pinned?.props.accessibilityHint).toEqual(expect.any(String));
        expect(pinned?.props.accessibilityHint).not.toBe('feature_disabled');
        expect(itemFor(menu, 'compact-app-destination:plugin:acme.later:later')?.subtitle).toBeUndefined();

        await menu.pressByTestIdAsync('tabbar-tab-plugin:acme.pinned:pinned');
        expect.soft(routeState.push).toHaveBeenLastCalledWith('/plugins/acme.pinned/pinned');
        await act(async () => { menuOf(menu).props.onOpenChange(true); });
        await menu.pressByTestIdAsync('compact-app-destination:plugin:acme.later:later');
        expect(routeState.push).toHaveBeenLastCalledWith('/plugins/acme.later/later');
    });

    it('keeps the declared reason when opening the pinned plugin page from More', async () => {
        surfaceState.platformOS = 'web';
        const pinned = page('pinned', RAIL);
        const reason = 'Connect this project.';
        setCatalog({
            pages: [{ ...pinned, availability: { ...pinned.availability,
                disabledWhen: { fact: 'project.exists', operator: 'equals', value: true },
                disabledReason: { key: 'pinned.setup', fallback: reason },
            } }],
            navigationPlacements: { phoneLauncher: { orderedIds: [], placements: { 'plugin:acme.pinned:pinned': 'pinned' } } },
        });
        const menu = await renderMenu();
        const tab = menu.findHostByTestId('tabbar-tab-plugin:acme.pinned:pinned');
        expect(tab?.props.accessibilityHint).toBe(reason);
        const id = 'compact-app-destination:plugin:acme.pinned:pinned';
        const row = itemFor(menu, id);
        expect(row?.subtitle).toBe(reason);
        expect(row?.accessibilityLabel).toContain(reason);

        await act(async () => { menuOf(menu).props.onOpenChange(true); });
        await menu.pressByTestIdAsync(id);
        expect(routeState.push).toHaveBeenLastCalledWith('/plugins/acme.pinned/pinned');
    });

    it('opens Search over the page in the active Account, and navigates every other shortcut through the one activation', async () => {
        const menu = await renderMenu();
        await select(menu, 'sessions-search-all-button');
        const scope = captureActiveServerAccountScopeLifetime()?.scope;
        expect(openUniversalSearch).toHaveBeenCalledWith(undefined, {
            accountId: scope?.accountId, serverId: scope?.serverId, sessionId: null, machineId: null, rootPath: null,
        });
        expect(routeState.push).not.toHaveBeenCalled();

        await select(menu, 'compact-app-destination:plugins');
        await select(menu, 'compact-app-destination:plugin:acme.notes:notes');
        expect(routeState.push.mock.calls.map(([href]) => href)).toEqual(['/plugins', '/plugins/acme.notes/notes']);
    });

    it('puts Settings on the custom bar when pinned and opens its catalog destination', async () => {
        setCatalog({ pages: [], navigationPlacements: {
            phoneLauncher: { orderedIds: [], placements: { settings: 'pinned' } },
        } });
        const screen = await renderMenu();
        const settings = screen.findHostByTestId('tabbar-tab-settings');
        expect(settings).not.toBeNull();
        expect(itemFor(screen, 'compact-app-destination:settings')?.category).toBe('onBar');
        await act(async () => settings?.props.onPress());
        expect(routeState.push).toHaveBeenLastCalledWith('/settings');
    });

    it('opens Home as its own page, marked while it is open', async () => {
        const menu = await renderMenu();
        expect(itemFor(menu, 'phone-launcher-home')?.checked).toBe(false);
        await select(menu, 'phone-launcher-home');
        expect(routeState.push.mock.calls.map(([href]) => href)).toEqual(['/home']);

        routeState.pathname = '/home';
        const { PhoneMainAppTabBar } = await import('./PhoneDestinationsMenu');
        const onHome = await render(<PhoneMainAppTabBar activeTab="sessions" selectedDestinationId="/home" onTabPress={mainTabPress} />);
        expect(onHome.findHostByTestId('tabbar-tab-/home')?.props.accessibilityState?.selected).toBe(true);
        expect(itemFor(onHome, 'phone-launcher-home')?.checked).toBe(true);
    });

    it("carries the Bots faces and what needs you on the phone's one Bots entry", async () => {
        // DF-B1: this is the phone's only way to the roster, so it says what the lab's My work entry
        // said (b-rail Ap): a few faces, then what needs you.
        const bots = ['alpha', 'beta'].map((id) => createSessionListRenderableSessionFixture({
            id, metadata: { path: '/home/happier', bot: { kind: 'bot' } },
        }));
        storage.setState({ sessionListRowsByServerId: {
            ...storage.getState().sessionListRowsByServerId,
            [runtime.serverId]: Object.fromEntries(bots.map((row) => [row.id, row])),
        } });
        const menu = await renderMenu();
        expect(itemFor(menu, 'compact-app-destination:bots')?.rightElement).toBeTruthy();
    });

    // Owner 11-06 (lab mnBots A): a Bot is a bar destination like any other — Bar, More or none — through the
    // one placement owner; on the bar it is its face with its needs-you dot, and one tap opens its conversation.
    it('places each Bot on the Bar, in More or nowhere, and opens its conversation from the bar', async () => {
        vi.stubGlobal('window', { location: { pathname: '/', search: '', hash: '' }, addEventListener: () => {}, removeEventListener: () => {} });
        onTestFinished(() => { vi.unstubAllGlobals(); });
        const botId = (sessionId: string) => `bot:${runtime.serverId}:${sessionId}`;
        setCatalog({ pages: [], navigationPlacements: { phoneLauncher: { orderedIds: [], placements: {
            [botId('gardener')]: 'pinned', [botId('reviewer')]: 'overflow' } } } });
        const needsYou = createSessionViewerFixture({ attention: { needsAttention: true,
            reasons: ['permission_required'], primary: 'permission_required', presentation: 'full' } });
        const rows = [
            createSessionListRenderableSessionFixture({ id: 'gardener', metadata: { path: '/repo', name: 'Gardener', bot: { kind: 'bot' } },
                hasPendingPermissionRequests: true, pendingRequestObservedAt: Date.now(), viewer: needsYou }),
            createSessionListRenderableSessionFixture({ id: 'reviewer', metadata: { path: '/repo', name: 'Reviewer', bot: { kind: 'bot' } } }),
            createSessionListRenderableSessionFixture({ id: 'triage', metadata: { path: '/repo', name: 'Triage', bot: { kind: 'bot' } } }),
        ];
        storage.setState({ sessionListBotRowsByServerId: { [runtime.serverId]: Object.fromEntries(rows.map(row => [row.id, row])) } });
        const { CockpitTabBar } = await import('@/components/navigation/mobile/chrome/bars/CockpitTabBar');
        const menu = await renderMenu();
        const barTab = (id: string) => menu.findByType(CockpitTabBar).props.tabs
            .find((tab: { id: string }) => tab.id === id) as { label: string; badge?: unknown; icon: unknown } | undefined;
        // Bar: the Bot rides the bar after the tabs, as its face (not a glyph), with the needs-you dot.
        expect(barTab(botId('gardener'))).toMatchObject({ label: 'Gardener', badge: { kind: 'attention' } });
        expect(typeof barTab(botId('gardener'))?.icon).toBe('object');
        expect(barTab(botId('reviewer'))).toBeUndefined();
        expect(barTab(botId('triage'))).toBeUndefined();
        // More lists the Bot placed in More, and the pinned one under Pinned; a Bot left nowhere is not listed.
        const sections = groups(menu);
        expect(sections.more).toContain(`phone-launcher-bot:${botId('reviewer')}`);
        expect(sections.onBar).toContain(`phone-launcher-bot:${botId('gardener')}`);
        expect(Object.values(sections).flat()).not.toContain(`phone-launcher-bot:${botId('triage')}`);
        // One tap on the bar slot opens the Bot's conversation.
        routeState.push.mockReset();
        await act(async () => { menu.findHostByTestId(`tabbar-tab-${botId('gardener')}`)?.props.onPress(); });
        expect(JSON.stringify(routeState.push.mock.calls.at(-1))).toContain('gardener');
        // The same customizer lists every Bot beside the other destinations, each Bar, More or none.
        const { Modal } = await import('@/modal');
        const show = vi.spyOn(Modal, 'show');
        onTestFinished(() => { show.mockRestore(); });
        await select(menu, 'phone-launcher-customize');
        await vi.waitFor(() => expect(show).toHaveBeenCalled());
        const { NavigationPlacementCustomizer } = await import('@/components/ui/navigation/NavigationPlacementCustomizer');
        const shown = show.mock.calls.at(-1)?.[0];
        expect(shown?.component).toBe(NavigationPlacementCustomizer);
        const customizable: readonly NavigationPlacementItem[] = shown?.props?.items ?? [];
        const ids = customizable.map(item => item.id);
        expect(customizable.filter(item => item.id.startsWith('bot:'))).toEqual([
            expect.objectContaining({ id: botId('gardener'), title: 'Gardener', defaultPlacement: 'hidden' }),
            expect.objectContaining({ id: botId('reviewer'), title: 'Reviewer', defaultPlacement: 'hidden' }),
            expect.objectContaining({ id: botId('triage'), title: 'Triage', defaultPlacement: 'hidden' }),
        ]);
        // Each Bot follows the Bots roster entry.
        expect(ids.indexOf(botId('gardener'))).toBe(ids.indexOf('bots') + 1);
    });

    it('keeps a destination whose rail icon is hidden reachable from the phone', async () => {
        setCatalog({
            pages: [page('notes', { requestedPlacement: { kind: 'column', column: 'sessions' } })],
            navigationPlacements: { appRail: { orderedIds: ['plugin:acme.notes:notes'], placements: { 'plugin:acme.notes:notes': 'hidden' } } },
        });
        const menu = await renderMenu();
        expect(itemFor(menu, 'compact-app-destination:plugin:acme.notes:notes')).toBeTruthy();
    });
});
