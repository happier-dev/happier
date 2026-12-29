import * as React from 'react';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { standardCleanup } from '@/dev/testkit';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
import { act } from 'react-test-renderer';

import { renderScreen } from '@/dev/testkit';
import { lightTheme } from '@/theme';
import {
    clearActiveUnsavedChangesGuard,
    setActiveUnsavedChangesGuard,
} from '@/utils/navigation/runGuardedNavigation';

import { readHitArea } from '@/dev/testkit/harness/hitFrameReach';
import { createCommittedFiberRenderCounter, readTestRendererRoot } from '@/dev/testkit/performance/committedFiberCounts';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const pathnameState = vi.hoisted(() => ({ value: '/settings' }));
const viewportState = vi.hoisted(() => ({ height: 20000 }));
const routerPushSpy = vi.hoisted(() => vi.fn());
const routerNavigateSpy = vi.hoisted(() => vi.fn());

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        View: 'View',
        Pressable: 'Pressable',
        Text: 'Text',
        Dimensions: { get: () => ({ width: 1440, height: viewportState.height, scale: 1, fontScale: 1 }) },
        Platform: {
            OS: 'web',
            select: (options: any) => (options && 'default' in options ? options.default : undefined),
        },
    });
});

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({
        pathname: () => pathnameState.value,
        router: { navigate: routerNavigateSpy, push: routerPushSpy },
    }).module;
});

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

const account = createProviderSettingsAccountHarness();
const { storage: storageStore } = await import('@/sync/domains/state/storage');
const { settingsParse } = await import('@/sync/domains/settings/settings');
const { localSettingsParse } = await import('@/sync/domains/settings/localSettings');
const { loadSettingsPagePresentation } = await import('@/components/settings/catalog/loadSettingsPagePresentation');
const initialSettingsCatalogStorage = storageStore.getState();
let browser: Awaited<ReturnType<typeof installBrowserRuntimeForTests>> | null = null;

beforeEach(async () => {
    viewportState.height = 20000;
    browser = await installBrowserRuntimeForTests({ url: 'https://settings-sidebar.test/settings' });
    await account.restore({ settings: {} });
    storageStore.setState({
        settings: settingsParse({}),
        localSettings: localSettingsParse({ devModeEnabled: false, uiFontScale: 1 }),
    });
});

afterEach(async () => {
    await standardCleanup();
    await account.reset();
    storageStore.setState(initialSettingsCatalogStorage, true);
    browser?.restore();
    browser = null;
});

describe('SettingsSidebar', () => {
    afterEach(() => {
        pathnameState.value = '/settings';
        routerPushSpy.mockReset();
        routerNavigateSpy.mockReset();
        clearActiveUnsavedChangesGuard();
    });

    it('cold-mounts only nearby navigation sections while keeping the active page available', async () => {
        const { SettingsSidebar } = await import('./SettingsSidebar');
        pathnameState.value = '/settings/voice';
        viewportState.height = 360;
        const small = await renderScreen(<SettingsSidebar />);
        const isNavigationRow = (node: { type: unknown; props: { testID?: unknown } }) => typeof node.type === 'string'
            && typeof node.props.testID === 'string' && node.props.testID.startsWith('settings-sidebar.item.');
        const nearbyRows = small.findAll(isNavigationRow).length;
        expect(small.findByTestId('settings-sidebar.item.voice')).not.toBeNull();
        expect(small.findByTestId('settings-sidebar.item.settings')).not.toBeNull();
        await small.unmount();
        viewportState.height = 20000;
        const large = await renderScreen(<SettingsSidebar />);
        const allRows = large.findAll(isNavigationRow).length;
        expect(nearbyRows).toBeGreaterThan(1);
        expect(nearbyRows).toBeLessThan(allRows);
    });

    it('does not render for a params-only route change, since search hrefs are resolved at query time', async () => {
        const { SettingsSidebar } = await import('./SettingsSidebar');
        const { WorkspaceNavigationProvider } = await import('@/components/appShell/workspace/WorkspaceNavigationContext');
        const { resolveCompactAppDestinations } = await import('@/components/appShell/destinations/compactAppDestinationCatalog');
        const { createWorkspaceState, reduceWorkspaceState } = await import('@/components/appShell/workspace/workspaceState');
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: true, workflows: true, friends: false } });
        const navigation = { push: () => {}, replace: () => {}, back: () => {} };
        const usage = (layoutId: string) => ({ kind: 'settings' as const, params: { pageId: 'usage', layoutId } });
        const initial = createWorkspaceState({ id: 'usage', target: usage('costs'), pinned: false, preview: false });
        const valueFor = (state: typeof initial) => ({
            active: true, state, catalog, canGoBack: false, canGoForward: false,
            openHref: () => true, activateTab: () => {}, closeTab: () => {}, closeTabs: () => {},
            dispatch: () => {}, navigationForTab: () => navigation, registerBackStep: () => () => {}, back: () => {}, forward: () => {},
        });
        let sidebarCommits = 0;
        // One element identity: only a context the sidebar reads can make this subtree commit again.
        const sidebar = <React.Profiler id="sidebar" onRender={() => { sidebarCommits += 1; }}><SettingsSidebar /></React.Profiler>;
        const tree = (state: typeof initial) => <WorkspaceNavigationProvider value={valueFor(state)}>{sidebar}</WorkspaceNavigationProvider>;
        const screen = await renderScreen(tree(initial));
        const before = sidebarCommits;
        expect(before).toBeGreaterThan(0);
        const plans = reduceWorkspaceState(initial, { type: 'setTarget', tabId: 'usage', target: usage('plans') });
        await act(async () => { screen.update(tree(plans)); });
        expect(sidebarCommits).toBe(before);
    });

    it('opens a sidebar destination within settings', async () => {
        const { SettingsSidebar } = await import('./SettingsSidebar');
        const screen = await renderScreen(React.createElement(SettingsSidebar));

        await screen.pressByTestIdAsync('settings-sidebar.item.notifications');
        expect(routerNavigateSpy).toHaveBeenCalledWith('/settings/notifications');
        expect(routerPushSpy).not.toHaveBeenCalled();
    });

    it('exposes the Settings home page as the first/top-level entry', async () => {
        pathnameState.value = '/settings/account';

        const { SettingsSidebar } = await import('./SettingsSidebar');
        const screen = await renderScreen(React.createElement(SettingsSidebar));

        await screen.pressByTestIdAsync('settings-sidebar.item.settings');
        expect(routerNavigateSpy).toHaveBeenCalledWith('/settings');
    });

    it('renders catalog groups as static section headers rather than pressable rows', async () => {
        const { SettingsSidebar } = await import('./SettingsSidebar');
        const screen = await renderScreen(React.createElement(SettingsSidebar));

        // A group is a label, not a destination: no row, and nothing to press.
        expect(screen.findByTestId('settings-sidebar.section.groupGeneral')).toBeTruthy();
        expect(screen.findByTestId('settings-sidebar.item.groupGeneral')).toBeNull();
        expect(screen.findByTestId('settings-sidebar.toggle.groupGeneral')).toBeNull();

        // Its pages are therefore always reachable — there is no collapsed state to recover from.
        expect(screen.findByTestId('settings-sidebar.item.appearance')).toBeTruthy();
        expect(screen.findByTestId('settings-sidebar.item.language')).toBeTruthy();
    });

    it('keeps the Settings home row navigable and free of a disclosure toggle', async () => {
        const { SettingsSidebar } = await import('./SettingsSidebar');
        const screen = await renderScreen(React.createElement(SettingsSidebar));

        expect(screen.findByTestId('settings-sidebar.item.settings')).toBeTruthy();
        expect(screen.findByTestId('settings-sidebar.toggle.settings')).toBeNull();
        // The home row stands alone above the first group — it gets no section label of its own.
        expect(screen.findByTestId('settings-sidebar.section.settings')).toBeNull();

        await screen.pressByTestIdAsync('settings-sidebar.item.settings');
        expect(routerNavigateSpy).toHaveBeenCalledWith('/settings');
    });

    it('orders the rail as home row, then each section label above its own pages', async () => {
        const { SettingsSidebar } = await import('./SettingsSidebar');
        const screen = await renderScreen(React.createElement(SettingsSidebar));

        // A row contributes several nodes carrying the same testID; keep first appearance only.
        const rail = [...new Set(screen
            .findAll((node: any) => typeof node.props?.testID === 'string'
                && /^settings-sidebar\.(item|section)\./.test(node.props.testID))
            .map((node: any) => node.props.testID.replace('settings-sidebar.', '')))];

        expect(rail[0]).toBe('item.settings');
        expect(rail[1]).toBe('section.groupProfileAndAccount');
        // A label owns the rows between it and the next label.
        expect(rail.slice(2, rail.indexOf('section.groupGeneral'))).toContain('item.account');
        expect(rail.indexOf('item.appearance')).toBeGreaterThan(rail.indexOf('section.groupGeneral'));
        expect(rail.indexOf('item.appearance')).toBeLessThan(rail.indexOf('section.groupAiAndAgents'));
    });

    it('lies on its host column\'s plane: neither the rail nor its scroller paints a ground of its own', async () => {
        const { SettingsSidebar } = await import('./SettingsSidebar');
        const screen = await renderScreen(React.createElement(SettingsSidebar));

        // The column (the app shell's, or the settings shell's own) owns the one plane; a rail that
        // painted it too would be a second owner, and `ItemList`'s default canvas would split the column.
        const root: any = screen.findByTestId('settings-sidebar');
        expect(flattenStyle(root.props.style).backgroundColor).toBeUndefined();
        const scroller: any = screen.findAllByType('ScrollView')[0];
        expect(scroller).toBeTruthy();
        expect(flattenStyle(scroller.props.style).backgroundColor).toBe('transparent');
    });

    it('updates the scroll fades without rendering the settings header or catalog again', async () => {
        const { SettingsSidebar } = await import('./SettingsSidebar');
        const counts = createCommittedFiberRenderCounter();
        let readRoot: ReturnType<typeof readTestRendererRoot> | undefined;
        const screen = await renderScreen(
            <React.Profiler id="settings" onRender={() => { if (readRoot) counts.onCommitRoot(readRoot()); }}>
                <SettingsSidebar />
            </React.Profiler>,
        );
        readRoot = readTestRendererRoot(screen.tree.root);
        counts.start();

        const scroller: any = screen.findAllByType('ScrollView')[0];
        expect(scroller.props.onLayout).toBeTypeOf('function');
        // Nothing to signal until the rail knows it overflows.
        expect(collectIconNames(screen)).not.toContain('caret-down');

        await act(async () => {
            scroller.props.onLayout({ nativeEvent: { layout: { width: 230, height: 400 } } });
            scroller.props.onContentSizeChange(230, 1600);
        });

        // Trailing edge now has content behind it: the gradient fades into the rail's own
        // plane — any other colour would read as a band rather than a fade.
        const fade: any = screen.findAllByType('LinearGradient')[0];
        expect(fade).toBeTruthy();
        // P1 §4.2: Settings navigation and its fades share the shell's canvas plane.
        expect(fade.props.colors).toContain(lightTheme.colors.background.canvas);
        // A caret centred over a navigation list's last row reads as that row's disclosure.
        expect(collectIconNames(screen)).not.toContain('caret-down');
        counts.stop();
        expect(counts.read().commits).toBeGreaterThan(0);
        expect(counts.read().rendersFor(SettingsSidebar)).toBe(0);
        expect(counts.read().renders.get('CollectionList') ?? 0).toBe(0);
    });

    it('marks the active row with a raised chip and a weight change, not colour alone', async () => {
        pathnameState.value = '/settings/appearance';

        const { SettingsSidebar } = await import('./SettingsSidebar');
        const screen = await renderScreen(React.createElement(SettingsSidebar));

        const selected = resolveRowPressableStyle(screen, 'settings-sidebar.item.appearance');
        const plain = resolveRowPressableStyle(screen, 'settings-sidebar.item.language');

        // Grey chip on the white rail, and it comes from the app-wide selection token: the rail
        // must not become a second decision-maker for what "selected" looks like.
        expect(selected.backgroundColor).toBe(lightTheme.colors.surface.elevated);
        expect(selected.backgroundColor).not.toBe(lightTheme.colors.surface.inset);
        expect(selected.borderRadius).toBeGreaterThan(0);
        expect(plain.backgroundColor).not.toBe(lightTheme.colors.surface.elevated);

        // WCAG 1.4.11: a ~1.09:1 fill cannot be the only selection indicator.
        const selectedWeight = resolveRowTitleWeight(screen, 'settings-sidebar.item.appearance');
        const plainWeight = resolveRowTitleWeight(screen, 'settings-sidebar.item.language');
        expect(selectedWeight).toBeTruthy();
        expect(selectedWeight).not.toBe(plainWeight);
    });

    it('supports page search and navigates when selecting a result', async () => {
        const { SettingsSidebar } = await import('./SettingsSidebar');
        const screen = await renderScreen(React.createElement(SettingsSidebar));

        await act(async () => {
            screen.changeTextByTestId('settings-sidebar.searchInput', 'notif');
            await loadSettingsPagePresentation();
        });

        await vi.waitFor(() => expect(screen.findByTestId('settings-sidebar.searchResult.notifications')).toBeTruthy());

        await screen.pressByTestIdAsync('settings-sidebar.searchResult.notifications');

        expect(routerNavigateSpy).toHaveBeenCalledWith('/settings/notifications');
        expect(routerPushSpy).not.toHaveBeenCalled();
    });

    it('opens the configured report issue destination from the rail and its search', async () => {
        const { Linking } = await import('react-native');
        const url = 'support-test://report';
        vi.stubEnv('EXPO_PUBLIC_HAPPIER_REPORT_ISSUE_URL', url);
        const supports = vi.spyOn(Linking, 'canOpenURL').mockResolvedValue(true);
        const open = vi.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
        try {
            const { SettingsSidebar } = await import('./SettingsSidebar');
            const screen = await renderScreen(<SettingsSidebar />);
            await screen.pressByTestIdAsync('settings-sidebar.item.reportIssue');
            await vi.waitFor(() => expect(open).toHaveBeenCalledWith(url));

            await act(async () => {
                screen.changeTextByTestId('settings-sidebar.searchInput', 'report issue');
                await loadSettingsPagePresentation();
            });
            await screen.pressByTestIdAsync('settings-sidebar.searchResult.reportIssue');
            await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(2));
            expect(routerNavigateSpy).not.toHaveBeenCalled();
        } finally {
            vi.unstubAllEnvs();
            supports.mockRestore();
            open.mockRestore();
        }
    });

    it('keeps the current settings screen when a route row encounters dirty active work', async () => {
        const requestDecision = vi.fn(async () => 'keepEditing' as const);
        setActiveUnsavedChangesGuard({
            isDirtyRef: { current: true },
            requestDecision,
            tag: 'SettingsSidebar.test.route',
        });
        const { SettingsSidebar } = await import('./SettingsSidebar');
        const screen = await renderScreen(React.createElement(SettingsSidebar));

        await screen.pressByTestIdAsync('settings-sidebar.item.notifications');

        expect(requestDecision).toHaveBeenCalledTimes(1);
        expect(routerPushSpy).not.toHaveBeenCalled();
    });

    it('discards dirty active work before navigating through a route row', async () => {
        const isDirtyRef = { current: true };
        const requestDecision = vi.fn(async () => 'discard' as const);
        setActiveUnsavedChangesGuard({
            isDirtyRef,
            requestDecision,
            tag: 'SettingsSidebar.test.discardRoute',
        });
        const { SettingsSidebar } = await import('./SettingsSidebar');
        const screen = await renderScreen(React.createElement(SettingsSidebar));

        await screen.pressByTestIdAsync('settings-sidebar.item.notifications');

        expect(requestDecision).toHaveBeenCalledTimes(1);
        expect(isDirtyRef.current).toBe(false);
        expect(routerNavigateSpy).toHaveBeenCalledWith('/settings/notifications');
    });

    it('keeps the current settings screen when a search result encounters dirty active work', async () => {
        const requestDecision = vi.fn(async () => 'keepEditing' as const);
        setActiveUnsavedChangesGuard({
            isDirtyRef: { current: true },
            requestDecision,
            tag: 'SettingsSidebar.test.search',
        });
        const { SettingsSidebar } = await import('./SettingsSidebar');
        const screen = await renderScreen(React.createElement(SettingsSidebar));
        await act(async () => {
            screen.changeTextByTestId('settings-sidebar.searchInput', 'notif');
            await loadSettingsPagePresentation();
        });

        await vi.waitFor(() => expect(screen.findByTestId('settings-sidebar.searchResult.notifications')).toBeTruthy());
        await screen.pressByTestIdAsync('settings-sidebar.searchResult.notifications');

        expect(requestDecision).toHaveBeenCalledTimes(1);
        expect(routerPushSpy).not.toHaveBeenCalled();
    });

    it('says so when a search matches nothing instead of leaving the rail blank', async () => {
        const { SettingsSidebar } = await import('./SettingsSidebar');
        const screen = await renderScreen(React.createElement(SettingsSidebar));

        await act(async () => {
            screen.changeTextByTestId('settings-sidebar.searchInput', 'zzqxv-no-such-setting');
            await loadSettingsPagePresentation();
        });

        await vi.waitFor(() => expect(screen.findByTestId('settings-sidebar.searchEmpty')).toBeTruthy());
    });

    it('finds the appearance page when searching for sidebar', async () => {
        const { SettingsSidebar } = await import('./SettingsSidebar');
        const screen = await renderScreen(React.createElement(SettingsSidebar));

        await act(async () => {
            screen.changeTextByTestId('settings-sidebar.searchInput', 'sidebar');
            await loadSettingsPagePresentation();
        });

        await vi.waitFor(() => expect(screen.findByTestId('settings-sidebar.searchResult.appearance')).toBeTruthy());
        await screen.pressByTestIdAsync('settings-sidebar.searchResult.appearance');
        expect(routerNavigateSpy).toHaveBeenCalledWith('/settings/appearance');
    });

    // Retargeted from `groupGeneral`: groups are static headers now, so the only rows that
    // still disclose children are the routed parents (machines / prompts / notifications).
    it('keeps a routed parent identity on hover and gives its disclosure a separate caret', async () => {
        const { SettingsSidebar } = await import('./SettingsSidebar');
        const screen = await renderScreen(React.createElement(SettingsSidebar));

        const row = screen.findByTestId('settings-sidebar.item.account') as any;
        expect(row).toBeTruthy();
        const iconNamesBefore = row.findAllByType('Icon').map((node: any) => node.props?.name).filter(Boolean);
        expect(iconNamesBefore).toContain('user-circle');
        expect(iconNamesBefore).not.toContain('caret-down');
        expect(iconNamesBefore).not.toContain('caret-right');

        await act(async () => {
            row.props.onHoverIn?.();
        });

        const rowHovered = screen.findByTestId('settings-sidebar.item.account') as any;
        expect(rowHovered).toBeTruthy();
        const iconNamesHovered = rowHovered.findAllByType('Icon').map((node: any) => node.props?.name).filter(Boolean);
        expect(iconNamesHovered).toContain('user-circle');
        const disclosure = screen.findByTestId('settings-sidebar.toggle.account');
        expect(disclosure?.props.accessibilityState).toMatchObject({ expanded: false });
        expect(disclosure?.findAll((node) => typeof node.type === 'string' && String(node.type) === 'Icon')
            .map((node) => node.props.name)).toContain('caret-right');

        await act(async () => {
            rowHovered.props.onHoverOut?.();
        });

        const rowAfter = screen.findByTestId('settings-sidebar.item.account') as any;
        expect(rowAfter).toBeTruthy();
        const iconNamesAfter = rowAfter.findAllByType('Icon').map((node: any) => node.props?.name).filter(Boolean);
        expect(iconNamesAfter).toContain('user-circle');
    });

    it('allows expanding a routed parent item via its separate disclosure toggle', async () => {
        const { SettingsSidebar } = await import('./SettingsSidebar');
        const screen = await renderScreen(React.createElement(SettingsSidebar));

        const accountRow: any = screen.findByTestId('settings-sidebar.item.account');
        expect(accountRow).toBeTruthy();

        await act(async () => {
            accountRow.props.onHoverIn?.();
        });

        await screen.pressByTestIdAsync('settings-sidebar.toggle.account');
        expect(routerNavigateSpy).not.toHaveBeenCalled();
        expect(screen.findByTestId('settings-sidebar.item.accountSecurity')).toBeTruthy();
    });
    it('keeps a subtree open only while the open page is inside it, or the person opened it for this page', async () => {
        const { SettingsSidebar } = await import('./SettingsSidebar');
        const { WorkspaceNavigationProvider } = await import('@/components/appShell/workspace/WorkspaceNavigationContext');
        const { resolveCompactAppDestinations } = await import('@/components/appShell/destinations/compactAppDestinationCatalog');
        const { createWorkspaceState, reduceWorkspaceState } = await import('@/components/appShell/workspace/workspaceState');
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: true, workflows: true, friends: false } });
        const navigation = { push: () => {}, replace: () => {}, back: () => {} };
        const page = (pageId: string) => ({ kind: 'settings' as const, params: { pageId } });
        const initial = createWorkspaceState({ id: 'settings', target: page('account/security'), pinned: false, preview: false });
        const valueFor = (state: typeof initial) => ({
            active: true, state, catalog, canGoBack: false, canGoForward: false,
            openHref: () => true, activateTab: () => {}, closeTab: () => {}, closeTabs: () => {},
            dispatch: () => {}, navigationForTab: () => navigation, registerBackStep: () => () => {}, back: () => {}, forward: () => {},
        }) as never;
        const sidebar = <SettingsSidebar />;
        const tree = (state: typeof initial) => <WorkspaceNavigationProvider value={valueFor(state)}>{sidebar}</WorkspaceNavigationProvider>;
        const go = (pageId: string) => reduceWorkspaceState(initial, { type: 'setTarget', tabId: 'settings', target: page(pageId) });

        const screen = await renderScreen(tree(initial));
        expect(screen.findByTestId('settings-sidebar.item.accountSecurity')).toBeTruthy();

        await act(async () => { screen.update(tree(go('agents'))); });
        expect(screen.findByTestId('settings-sidebar.item.accountSecurity')).toBeNull();

        await screen.pressByTestIdAsync('settings-sidebar.toggle.account');
        expect(screen.findByTestId('settings-sidebar.item.accountSecurity')).toBeTruthy();

        await act(async () => { screen.update(tree(go('appearance'))); });
        expect(screen.findByTestId('settings-sidebar.item.accountSecurity')).toBeNull();
    });
    it('reaches the pointer floor with the caret\'s hit area while it stays drawn at its own size', async () => {
        const { SettingsSidebar } = await import('./SettingsSidebar');
        const screen = await renderScreen(React.createElement(SettingsSidebar));
        const accountRow: any = screen.findByTestId('settings-sidebar.item.account');
        await act(async () => {
            accountRow.props.onHoverIn?.();
        });

        const toggle: any = screen.findByTestId('settings-sidebar.toggle.account');
        await act(async () => toggle.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 14, height: 14 } } }));
        const area = readHitArea(screen.findByTestId('settings-sidebar.toggle.account') as any, { width: 14, height: 14 });
        expect(area.width).toBe(24);
        expect(area.height).toBe(24);
    });
    it("keeps a collection's own add and setup pages out of the rail while search still finds them", async () => {
        const { SettingsSidebar } = await import('./SettingsSidebar');
        const screen = await renderScreen(React.createElement(SettingsSidebar));

        // Machines adds from its own "+" menu: the rail row has no disclosure and lists no action rows.
        expect(screen.findByTestId('settings-sidebar.item.machines')).toBeTruthy();
        expect(screen.findByTestId('settings-sidebar.toggle.machines')).toBeFalsy();
        expect(screen.findByTestId('settings-sidebar.item.machinesAdd')).toBeFalsy();

        await act(async () => {
            screen.changeTextByTestId('settings-sidebar.searchInput', 'ssh');
            await loadSettingsPagePresentation();
        });
        await vi.waitFor(() => expect(screen.findByTestId('settings-sidebar.searchResult.machinesAdd')).toBeTruthy());
    });

    it('keeps the page selected while one of its search-only pages is open', async () => {
        pathnameState.value = '/settings/machines/add';

        const { SettingsSidebar } = await import('./SettingsSidebar');
        const screen = await renderScreen(React.createElement(SettingsSidebar));

        expect(resolveRowPressableStyle(screen, 'settings-sidebar.item.machines').backgroundColor).toBe(lightTheme.colors.surface.elevated);
    });
});

function collectIconNames(screen: Awaited<ReturnType<typeof renderScreen>>): string[] {
    return screen.findAllByType('Icon').map((node: any) => node.props?.name).filter(Boolean);
}

function flattenStyle(style: unknown): Record<string, any> {
    if (!style) return {};
    if (Array.isArray(style)) {
        return style.reduce<Record<string, any>>((acc, entry) => ({ ...acc, ...flattenStyle(entry) }), {});
    }
    if (typeof style === 'object') return style as Record<string, any>;
    return {};
}

/** Item's row style is a function of press state; resolve it the way the renderer would. */
function resolveRowPressableStyle(
    screen: Awaited<ReturnType<typeof renderScreen>>,
    testID: string,
): Record<string, any> {
    const row = screen.findAll((node: any) => (
        node.props?.testID === testID && typeof node.props?.style === 'function'
    ))[0];
    expect(row).toBeTruthy();
    return flattenStyle((row as any).props.style({ pressed: false }));
}

/** The non-colour half of the selection indicator: whatever carries the title's weight. */
function resolveRowTitleWeight(
    screen: Awaited<ReturnType<typeof renderScreen>>,
    testID: string,
): string | number | undefined {
    const row: any = screen.findByTestId(testID);
    expect(row).toBeTruthy();
    const title = row.findAllByType('Text')[0];
    expect(title).toBeTruthy();
    const style = flattenStyle(title.props?.style);
    return style.fontWeight ?? style.fontFamily;
}
