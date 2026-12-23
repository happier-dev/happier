import * as React from 'react';
import { View } from 'react-native';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { standardCleanup } from '@/dev/testkit';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';

import { renderScreen } from '@/dev/testkit';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const featureGateState = vi.hoisted(() => ({
    enabled: (_featureId: string) => true,
}));
const pathnameState = vi.hoisted(() => ({ value: '/settings' }));
const routerPushSpy = vi.hoisted(() => vi.fn());
const routerNavigateSpy = vi.hoisted(() => vi.fn());

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        View: 'View',
        Pressable: 'Pressable',
        Text: 'Text',
        Platform: {
            OS: 'web',
            select: (options: any) => (options && 'default' in options ? options.default : undefined),
        },
        useWindowDimensions: () => ({ width: 390, height: 844, scale: 1, fontScale: 1 }),
    });
});

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({
        pathname: () => pathnameState.value,
        router: { navigate: routerNavigateSpy, push: routerPushSpy },
    }).module;
});

vi.mock('@/hooks/server/useFeatureEnabled', () => ({
    useFeatureEnabled: (featureId: string) => featureGateState.enabled(featureId),
}));

vi.mock('@/sync/domains/state/storage', async (importOriginal) => importOriginal());

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    // Page search words are translation keys; resolve them in English (as the catalog owner test does)
    // so a page is found by its words. Every other key renders as itself.
    const { settingsSearchKeywordsTranslations } = await import('@/text/translations/settingsSearchKeywordsTranslations');
    const english: Record<string, string> = settingsSearchKeywordsTranslations.en.settingsSearchKeywords;
    return createTextModuleMock({
        translate: (key) => (key.startsWith('settingsSearchKeywords.') ? english[key.slice('settingsSearchKeywords.'.length)] : undefined) ?? key,
    });
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

// Only the native recycler is substituted (jsdom has no viewport); result rows, windowing data and presentation stay real.
vi.mock('@legendapp/list/react-native', async (importOriginal) => {
    const { createCapturingLegendListMock } = await import('@/dev/testkit/mocks/legendList');
    return createCapturingLegendListMock({ original: await importOriginal<Record<string, unknown>>() }).module;
});

vi.mock('@expo/vector-icons', () => ({
    Ionicons: 'Ionicons',
}));

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock().module;
});

vi.mock('expo-clipboard', () => ({
    setStringAsync: async () => {},
}));

vi.mock('@/components/ui/text/Text', () => ({
    Text: 'StyledText',
    TextInput: 'TextInput',
}));

// Storage and row components can reach Sync; install the transport before loading consumers.
installDisconnectedServerSocketBoundary();
const { storage: storageStore } = await import('@/sync/domains/state/storage');
const { settingsParse } = await import('@/sync/domains/settings/settings');
const { localSettingsParse } = await import('@/sync/domains/settings/localSettings');
const { Item } = await import('@/components/ui/lists/Item');
const initialSettingsCatalogStorage = storageStore.getState();

beforeEach(async () => {
    installDisconnectedServerSocketBoundary();
    await loadSyncSingletonForTests();
    storageStore.setState({
        settings: settingsParse({}),
        localSettings: localSettingsParse({ devModeEnabled: false, uiFontScale: 1 }),
    });
});

afterEach(async () => {
    await standardCleanup();
    storageStore.setState(initialSettingsCatalogStorage, true);
});

describe('SettingsPageSearch', () => {
    afterEach(() => {
        routerNavigateSpy.mockReset();
    });

    async function renderSearch() {
        const { SettingsPageSearch } = await import('./SettingsPageSearch');
        const { SettingsShell } = await import('./SettingsShell');
        return await renderScreen(
            <SettingsShell><SettingsPageSearch>
                <Item testID="settings-overview-content" title="overview" />
            </SettingsPageSearch></SettingsShell>,
        );
    }

    async function openSearchField(screen: Awaited<ReturnType<typeof renderSearch>>) {
        await screen.pressByTestIdAsync('settings-page-search-toggle');
    }

    /** Types a query and waits for its answer: the pages' own words load with the first search. */
    async function typeQuery(screen: Awaited<ReturnType<typeof renderSearch>>, query: string) {
        await act(async () => { screen.changeTextByTestId('settings-page-search', query); });
        if (query.trim().length === 0) return;
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(screen.findAll((node) => typeof node.props.testID === 'string'
                && (node.props.testID.startsWith('settings-page-search.result') || node.props.testID === 'settings-page-search.empty')).length)
                .toBeGreaterThan(0);
        });
    }

    it('places the phone Side Chat launcher beside search in the Settings title row', async () => {
        const { SettingsPageSearch } = await import('./SettingsPageSearch');
        const { SettingsShell } = await import('./SettingsShell');
        const { SideChatLauncherReserveContext, SideChatInFlowLauncherContext, useSideChatTitleRowClaims } =
            await import('@/components/sessions/sideChat/sideChatLauncherReserve');
        function LauncherHost() {
            const claims = useSideChatTitleRowClaims(true);
            return <SideChatLauncherReserveContext.Provider value={60}>
                <SideChatInFlowLauncherContext.Provider value={{ ...claims, launcher: <View testID="test-side-chat-launcher" /> }}>
                    <SettingsShell><SettingsPageSearch>{null}</SettingsPageSearch></SettingsShell>
                </SideChatInFlowLauncherContext.Provider>
            </SideChatLauncherReserveContext.Provider>;
        }
        const screen = await renderScreen(<LauncherHost />);
        expect(screen.findByTestId('settings-page-header-side-chat-reserve')).toBeTruthy();
        expect(screen.findByTestId('test-side-chat-launcher')).toBeTruthy();
        await openSearchField(screen);
        expect(screen.findByTestId('settings-page-search')).toBeTruthy();
    });

    // Opus visual CHANGES (12-18): the Settings overview's account header, below the title row, took the launcher and
    // drew it orphaned under "Your account". Only the title row stands in the page's top corner.
    it('keeps the phone Side Chat launcher in the title row when the page body draws its own header', async () => {
        const { SettingsPageSearch } = await import('./SettingsPageSearch');
        const { SettingsShell } = await import('./SettingsShell');
        const { PageHeader } = await import('@/components/ui/layout/PageHeader');
        const { SideChatLauncherReserveContext, SideChatInFlowLauncherContext, useSideChatTitleRowClaims } =
            await import('@/components/sessions/sideChat/sideChatLauncherReserve');
        function LauncherHost() {
            const claims = useSideChatTitleRowClaims(true);
            return <SideChatLauncherReserveContext.Provider value={60}>
                <SideChatInFlowLauncherContext.Provider value={{ ...claims, launcher: <View testID="test-side-chat-launcher" /> }}>
                    <SettingsShell><SettingsPageSearch>
                        <PageHeader testID="settings-account-header" title="Your account" />
                    </SettingsPageSearch></SettingsShell>
                </SideChatInFlowLauncherContext.Provider>
            </SideChatLauncherReserveContext.Provider>;
        }
        const screen = await renderScreen(<LauncherHost />);
        expect(screen.findByTestId('settings-account-header')).toBeTruthy();
        expect(screen.findByTestId('settings-account-header-side-chat-reserve')).toBeNull();
        const titleRowSlot = screen.findByTestId('settings-page-header-side-chat-reserve');
        expect(titleRowSlot?.findAll(node => node.props.testID === 'test-side-chat-launcher').length).toBeGreaterThan(0);
        expect(screen.findAllByTestId('settings-page-search-toggle').length).toBeGreaterThan(0);
    });

    // VOICE-VISUAL 12-19: live on a 390 phone the search toggle's hit area was 40 px wide, its trailing side taken by the
    // launcher's target. Between the toggle's square and the launcher's there is room for both whole 44 px targets.
    it('leaves the search toggle and the title-row Side Chat launcher each a whole touch target', async () => {
        const { StyleSheet } = await import('react-native');
        const { HAPPIER_ICON_BUTTON_SIZE, HAPPIER_PAGE_METRICS } = await import('@happier-dev/plugin-ui/presentation');
        const { HAPPIER_DEFAULT_MINIMUM_INTERACTIVE_TARGET_SIZE: target } = await import('@happier-dev/plugin-ui/environment');
        const { SettingsPageSearch } = await import('./SettingsPageSearch');
        const { SettingsShell } = await import('./SettingsShell');
        const { SideChatLauncherReserveContext, SideChatInFlowLauncherContext, useSideChatTitleRowClaims } =
            await import('@/components/sessions/sideChat/sideChatLauncherReserve');
        function LauncherHost() {
            const claims = useSideChatTitleRowClaims(true);
            return <SideChatLauncherReserveContext.Provider value={60}>
                <SideChatInFlowLauncherContext.Provider value={{ ...claims, launcher: <View testID="test-side-chat-launcher" /> }}>
                    <SettingsShell><SettingsPageSearch>{null}</SettingsPageSearch></SettingsShell>
                </SideChatInFlowLauncherContext.Provider>
            </SideChatLauncherReserveContext.Provider>;
        }
        const screen = await renderScreen(<LauncherHost />);
        const slot = screen.findHostByTestId('settings-page-header-side-chat-reserve');
        expect(slot).toBeTruthy();
        let row = slot?.parent ?? null;
        while (row && typeof StyleSheet.flatten(row.props.style)?.gap !== 'number') row = row.parent;
        const rowGap = StyleSheet.flatten(row?.props.style)?.gap as number;
        const freeSpace = rowGap + (StyleSheet.flatten(slot?.props.style)?.marginLeft as number);
        // A finger's title-row control is drawn at the page control height; the launcher at the icon-button square.
        expect(freeSpace).toBeGreaterThanOrEqual((target - HAPPIER_PAGE_METRICS.controlHeightPx) / 2 + (target - HAPPIER_ICON_BUTTON_SIZE) / 2);
    });

    // Owner 11-10: Settings is a main screen, its search a magnifier on the title row, opening the field beneath.
    it('keeps the search field behind the title row\'s magnifier until it is opened, and closing it clears the query', async () => {
        const screen = await renderSearch();
        expect(screen.findByTestId('settings-page-search')).toBeNull();
        expect(screen.findByTestId('settings-overview-content')).toBeTruthy();

        await openSearchField(screen);
        await typeQuery(screen, 'notif');
        expect(screen.findByTestId('settings-page-search.result.notifications')).toBeTruthy();

        await openSearchField(screen);
        expect(screen.findByTestId('settings-page-search')).toBeNull();
        expect(screen.findByTestId('settings-overview-content')).toBeTruthy();
    });

    it('shows the page until a query is typed, then the pages and settings it finds instead', async () => {
        const screen = await renderSearch();
        await openSearchField(screen);
        expect(screen.findByTestId('settings-overview-content')).toBeTruthy();

        await typeQuery(screen, 'notif');

        expect(screen.findByTestId('settings-overview-content')).toBeNull();
        expect(screen.findByTestId('settings-page-search.result.notifications')).toBeTruthy();
        // Settings stand under the section they live in, once their own words have loaded.
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(screen.findByTestId('settings-page-search.result.group.section.0')).toBeTruthy();
        });

        await screen.pressByTestIdAsync('settings-page-search.result.notifications');
        expect(routerNavigateSpy).toHaveBeenCalledWith('/settings/notifications?settingsSearch=1');
    });

    it('opens a setting at its row, and keeps the query for the way back', async () => {
        const { SettingsPageSearch } = await import('./SettingsPageSearch');
        const { SettingsShell } = await import('./SettingsShell');
        const screen = await renderSearch();
        await openSearchField(screen);
        await typeQuery(screen, 'itemDensity');

        await screen.pressByTestIdAsync('settings-page-search.result.setting.appearance.density');
        expect(routerNavigateSpy).toHaveBeenCalledWith('/settings/appearance?setting=appearance.density&settingsSearch=1');

        // Hosted Settings replaces its selected leaf, not the shared layout/shell.
        await act(async () => {
            screen.update(<SettingsShell><Item testID="appearance-leaf" title="appearance" /></SettingsShell>);
        });
        expect(screen.findByTestId('settings-page-search')).toBeNull();
        expect(screen.findByTestId('appearance-leaf')).toBeTruthy();
        await act(async () => {
            screen.update(<SettingsShell><SettingsPageSearch>
                <Item testID="settings-overview-content" title="overview" />
            </SettingsPageSearch></SettingsShell>);
        });
        expect(screen.findByTestId('settings-page-search')?.props.value).toBe('itemDensity');
        expect(screen.findByTestId('settings-page-search.result.setting.appearance.density')).toBeTruthy();
    });

    it('shades the title row\'s lower edge once the page scrolls beneath it', async () => {
        const { StyleSheet } = await import('react-native');
        const screen = await renderSearch();
        const shade = () => {
            const opacity = StyleSheet.flatten(screen.findHostByTestId('pane-header-shade')?.props.style)?.opacity as unknown;
            return typeof opacity === 'number' ? opacity : (opacity as { __getValue(): number } | undefined)?.__getValue();
        };
        expect(shade()).toBe(0);
        const body = screen.findAllByTestId('settings-page-body').find(node => typeof node.props.onScroll === 'function');
        await act(async () => { body?.props.onScroll({ nativeEvent: { contentOffset: { x: 0, y: 40 } } }); });
        expect(shade()).toBe(1);
    });

    it('says so when nothing matches', async () => {
        const screen = await renderSearch();
        await openSearchField(screen);
        await typeQuery(screen, 'zzqxv-no-such-setting');
        expect(screen.findByTestId('settings-page-search.empty')).toBeTruthy();
    });
});
