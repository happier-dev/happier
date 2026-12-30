import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { act } from 'react-test-renderer';

import { renderSettingsView, standardCleanup } from '@/dev/testkit';
import type { createExpoRouterMock } from '@/dev/testkit/mocks/router';

vi.mock('expo-router/build/react-navigation/native/index', async () => (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());

const mocks = vi.hoisted(() => ({
    pathname: '/settings/plugins',
    params: {} as Record<string, string>,
    deviceType: 'tablet' as 'phone' | 'tablet',
    installedPlugins: [] as unknown[],
    installedPluginsRead: true,
    // A chosen Machine by default; the no-Machine page is its own case.
    targetChosen: true,
    emptyMachineInventory: false,
    activeView: 'installed' as 'installed' | 'discover',
    setActiveView: vi.fn(),
    pluginActionApproval: { approvalId: null, approvalPending: false, serverId: null, approvalSummary: null } as {
        approvalId: string | null; approvalPending: boolean; serverId: string | null; approvalSummary: null;
    },
}));

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    View: 'View',
    Text: 'Text',
    TextInput: 'TextInput',
    ScrollView: 'ScrollView',
    Pressable: React.forwardRef((props: Readonly<Record<string, unknown>>, ref: unknown) => (
        React.createElement('Pressable', { ...props, ref }, (props as { children?: React.ReactNode }).children)
    )),
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

const routerMock = vi.hoisted(() => ({ value: null as ReturnType<typeof createExpoRouterMock> | null }));
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    routerMock.value = createExpoRouterMock({ pathname: () => mocks.pathname, params: () => mocks.params });
    return routerMock.value.module;
});
vi.mock('@/hooks/server/useFeatureEnabled', () => ({ useFeatureEnabled: () => false }));
// Whether a side pane exists is the platform's answer (phone or not); the shared details pane itself is real.
vi.mock('@/utils/platform/responsive', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    useDeviceType: () => mocks.deviceType,
    useHeaderHeight: () => 56,
}));
// The animated column host draws what the pane owner decided; render its panes in place.
vi.mock('@/components/ui/panels/MultiPaneHostWithBottom', () => ({
    MultiPaneHostWithBottom: (props: Readonly<{ main: React.ReactNode; detailsPane?: React.ReactNode }>) => (
        React.createElement('MultiPaneHostStub', null, props.main, props.detailsPane ?? null)
    ),
}));
vi.mock('./model/usePluginSettingsScreenState', () => ({
    usePluginSettingsScreenState: () => ({
        activeView: mocks.activeView,
        setActiveView: mocks.setActiveView,
        // As the real model projects the selection below: an unselected target carries its typed need.
        readOnlySnapshotNotice: mocks.targetChosen ? null
            : { reason: 'noTarget', need: { kind: mocks.emptyMachineInventory ? 'noMachine' : 'loading' } },
        pendingPluginChanges: [],
        daemonOperationsAvailable: true,
        isPluginActionInFlight: () => false,
        pluginActionApproval: mocks.pluginActionApproval,
        administrationTargetSelection: mocks.targetChosen
            ? { state: { kind: 'online' }, candidates: [], selectedTarget: { serverIdentityId: 'server-a', machineId: 'machine-a' }, canExecute: true, resolveExecutionTarget: () => null }
            : { state: { kind: 'unselected' }, candidates: [], inventoryStatus: mocks.emptyMachineInventory ? 'idle' : 'loading', selectedTarget: null, canExecute: false, resolveExecutionTarget: () => null },
        installedPlugins: mocks.installedPlugins,
        installedPluginById: new Map(),
        canRefreshInstalledPlugins: true,
        runInstalledPluginAction: () => {},
        discoverSources: [],
        selectedDiscoverSourceId: null,
        setSelectedDiscoverSourceId: () => {},
        discoverSearchText: '',
        setDiscoverSearchText: () => {},
        refreshDiscover: () => {},
        canRefreshDiscover: true,
        loadingDiscover: false,
        loadingMoreDiscover: false,
        discoverEntries: [],
        discoverError: null,
        discoverStale: false,
        discoverSourceStatuses: [],
        discoverDiagnostics: [],
        discoverNonInstallable: [],
        discoverHasNextPage: false,
        loadMoreDiscover: () => {},
        runCatalogAction: () => {},
        canRunDiscoverActions: mocks.targetChosen,
        developmentPlugins: [],
        developmentCreateAvailable: false,
        developmentSourceInstallAvailable: false,
        runDevelopmentAction: () => {},
        runDevelopmentCreate: () => {},
        runDevelopmentSourceInstall: () => {},
        currentDiagnostics: [],
        refreshPluginTruth: () => {},
        installedPluginsRead: mocks.installedPluginsRead,
        pluginProjectionById: {},
        discoverResultsSearchText: '',
        clearDiscoverSearch: () => {},
    }),
}));
vi.mock('./detail/PluginDetailScreen', async () => ({
    PluginDetailView: (await import('@/dev/testkit/mocks/components')).createPassThroughComponent('PluginDetailView'),
}));
vi.mock('./listing/PluginListingScreen', async () => ({
    PluginListingPane: (await import('@/dev/testkit/mocks/components')).createPassThroughComponent('PluginListingPane'),
}));
vi.mock('@/components/settings/machines/MachineAdministrationTargetSelector', async () => ({
    MachineAdministrationTargetSelector: (await import('@/dev/testkit/mocks/components')).createPassThroughComponent('MachineAdministrationTargetSelector'),
}));
vi.mock('./machines/PluginMachineMatrixSection', async () => ({
    PluginMachineMatrixSection: (await import('@/dev/testkit/mocks/components')).createPassThroughComponent('PluginMachineMatrixSection'),
}));
vi.mock('./PluginAccountDataEraseRecoverySection', async () => ({
    PluginAccountDataEraseRecoverySection: (await import('@/dev/testkit/mocks/components')).createPassThroughComponent('PluginAccountDataEraseRecoverySection'),
}));
vi.mock('./NativeAppPluginPanelsSettingsEntry', async () => ({
    NativeAppPluginPanelsSettingsEntry: (await import('@/dev/testkit/mocks/components')).createPassThroughComponent('NativeAppPluginPanelsSettingsEntry'),
}));
vi.mock('./PluginMarketplaceSections', async () => {
    const { createPassThroughComponent } = await import('@/dev/testkit/mocks/components');
    return {
        DevelopmentPluginsSection: createPassThroughComponent('DevelopmentPluginsSection'),
        // A collection section is the page: it draws the page's header and footer around its items.
        DiscoverListingsSection: (props: Readonly<{ header?: React.ReactNode; footer?: React.ReactNode }>) => React.createElement(
            React.Fragment, null, props.header, React.createElement('DiscoverListingsSection', props), props.footer,
        ),
        DiscoverStatusSummary: createPassThroughComponent('DiscoverStatusSummary'),
        InstalledPluginsSection: (props: Readonly<{ header?: React.ReactNode; footer?: React.ReactNode }>) => React.createElement(
            React.Fragment, null, props.header, React.createElement('InstalledPluginsSection', props), props.footer,
        ),
        PendingPluginChangesSection: createPassThroughComponent('PendingPluginChangesSection'),
        PluginRoutineOperationSettlementRow: createPassThroughComponent('PluginRoutineOperationSettlementRow'),
        PluginDiagnosticsSnapshotSection: createPassThroughComponent('PluginDiagnosticsSnapshotSection'),
    };
});

import { PluginSettingsHomeScreen } from './PluginSettingsHomeScreen';

/**
 * The page renders under the app root's pane state: its details pane stands in the app's pane host
 * (`AppScopePaneHost`), exactly as in the app.
 */
async function renderInAppPanes(
    element: React.ReactElement,
    options: Parameters<typeof renderSettingsView>[1] = {},
): ReturnType<typeof renderSettingsView> {
    const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
    const Outer = options?.wrapper;
    return renderSettingsView(element, {
        ...options,
        wrapper: (props: React.PropsWithChildren) => React.createElement(
            AppPaneProvider,
            null,
            Outer ? React.createElement(Outer, null, props.children) : props.children,
        ),
    });
}


const MANAGEMENT_VIEW_TEST_ID_PREFIX = 'settings.plugins.management.view:';

async function readManagementSegmentIds(wrap?: (element: React.ReactElement) => React.ReactElement): Promise<readonly string[]> {
    const element = React.createElement(PluginSettingsHomeScreen);
    const screen = await renderInAppPanes(wrap ? wrap(element) : element);
    return [...new Set(screen
        .findAll((node) => typeof node.props?.testID === 'string'
            && node.props.testID.startsWith(MANAGEMENT_VIEW_TEST_ID_PREFIX)
            && node.props.testID !== `${MANAGEMENT_VIEW_TEST_ID_PREFIX}thumb`)
        .map((node) => String(node.props.testID).slice(MANAGEMENT_VIEW_TEST_ID_PREFIX.length)))];
}

describe('Settings > Plugins information architecture', () => {
    beforeEach(() => {
        mocks.activeView = 'installed';
        mocks.pathname = '/settings/plugins';
        mocks.params = {};
        mocks.deviceType = 'tablet';
        mocks.installedPlugins = [];
        mocks.installedPluginsRead = true;
        mocks.targetChosen = true;
        mocks.emptyMachineInventory = false;
        mocks.pluginActionApproval = { approvalId: null, approvalPending: false, serverId: null, approvalSummary: null };
        mocks.setActiveView.mockClear();
        if (!routerMock.value) throw new Error('Router boundary must be installed');
        routerMock.value.resetParams();
        for (const spy of Object.values(routerMock.value.spies)) spy.mockClear();
    });

    afterEach(() => {
        standardCleanup();
    });

    /**
     * The home screen previously split the four destinations across two
     * segmented controls, so whichever bar did not own the active value
     * rendered with nothing selected. One navigation owner means the active
     * value is always one of the segments the reader can see.
     */
    it('renders one app-host navigation owner whose segments contain the active view', async () => {
        mocks.pathname = '/plugins';
        for (const activeView of ['installed', 'discover'] as const) {
            mocks.activeView = activeView;
            const segmentIds = await readManagementSegmentIds();
            expect(segmentIds).toEqual(['installed', 'discover']);
            expect(segmentIds).toContain(activeView);
            standardCleanup();
        }
    });

    it('offers no installed search, filter or view choice until a Machine is chosen, and Add from the start', async () => {
        mocks.targetChosen = false;
        mocks.installedPlugins = [
            { pluginId: 'acme.alpha', title: 'Alpha', description: null, version: '1', enabled: false, source: { kind: 'npm', locator: 'a' }, install: { mode: 'copy', manifestVersion: '1' }, compatibility: { status: 'compatible', diagnostics: [] }, diagnostics: [] },
        ];
        const screen = await renderInAppPanes(React.createElement(PluginSettingsHomeScreen));
        expect(screen.findByTestId('settings.plugins.marketplace.installed.search')).toBeNull();
        expect(screen.findByTestId('settings.plugins.marketplace.installed.statusFilter')).toBeNull();
        expect(screen.findAll((node) => typeof node.props?.testID === 'string' && node.props.testID.startsWith('settings.plugins.collectionView'))).toHaveLength(0);
        // Finding a plugin needs no Machine; its listing asks for one at Install.
        await act(async () => { screen.pressByTestId('settings.plugins.add'); });
        const { Modal } = await import('@/modal');
        expect((vi.mocked(Modal.show).mock.calls.at(-1)?.[0] as { chrome?: { testID?: string } } | undefined)?.chrome?.testID).toBe('plugins.add');
        expect(screen.findAll((node) => String(node.type) === 'MachineAdministrationTargetSelector')).toHaveLength(1);
    });

    it('keeps the Machine chip on the page on a phone, where the page tells people to choose a machine', async () => {
        mocks.targetChosen = false;
        const { NavigationTitleChromeProvider } = await import('@/components/ui/layout/PageHeader');
        // Phone chrome shows the title in the navigation bar; ordinary page actions fold into its "⋯".
        const screen = await renderInAppPanes(<NavigationTitleChromeProvider showsTitle>
            <PluginSettingsHomeScreen />
        </NavigationTitleChromeProvider>);
        expect(screen.findAll((node) => String(node.type) === 'MachineAdministrationTargetSelector')).toHaveLength(1);
    });

    it('opens Add a machine from Settings Plugins when the machine inventory is empty', async () => {
        mocks.targetChosen = false;
        mocks.emptyMachineInventory = true;
        const screen = await renderInAppPanes(React.createElement(PluginSettingsHomeScreen));
        await act(async () => { screen.pressByTestId('settings.plugins.addMachine'); });
        expect(routerMock.value?.spies.push).toHaveBeenCalledWith('/settings/machines/add');
        expect(screen.findAll((node) => String(node.type) === 'MachineAdministrationTargetSelector')).toHaveLength(0);
    });

    it('browses, searches and adds with no Machine, and leads to adding one instead of an empty chooser', async () => {
        mocks.targetChosen = false;
        mocks.emptyMachineInventory = true;
        // Browse is the app host's view; Settings Plugins always shows Installed.
        mocks.pathname = '/plugins';
        mocks.activeView = 'discover';
        const screen = await renderInAppPanes(React.createElement(PluginSettingsHomeScreen));
        expect(screen.findByTestId('settings.plugins.add')).not.toBeNull();
        expect(screen.findByTestId('settings.plugins.marketplace.search')?.props.editable).not.toBe(false);
        expect(screen.findByTestId('settings.plugins.addMachine')).not.toBeNull();
        expect(screen.findAll((node) => String(node.type) === 'MachineAdministrationTargetSelector')).toHaveLength(0);
    });

    it('projects an unselected administration target as noTarget while the installed snapshot is unread', async () => {
        mocks.targetChosen = false;
        mocks.installedPluginsRead = false;
        const screen = await renderInAppPanes(React.createElement(PluginSettingsHomeScreen));
        const installedSection = screen.root.findAll((node) => String(node.type) === 'InstalledPluginsSection')[0];
        expect(installedSection?.props.collectionState).toBe('noTarget');
    });

    it('leaves the Installed | Browse choice to the Plugins column beside the app rail, and keeps it where there is no column', async () => {
        const { AppShellColumnContext } = await import('@/components/navigation/shell/appRail/appShellColumnContext');
        const inShell = (columnVisible: boolean) => (element: React.ReactElement) => React.createElement(
            AppShellColumnContext.Provider,
            { value: { present: true, columnVisible } },
            element,
        );
        mocks.pathname = '/plugins';
        expect(await readManagementSegmentIds(inShell(true))).toEqual([]);
        standardCleanup();
        // The column is hidden: the page offers the choice itself.
        expect(await readManagementSegmentIds(inShell(false))).toEqual(['installed', 'discover']);
        standardCleanup();
        // Settings is management only; discovery lives in the app host. One added plugin keeps the header Add.
        mocks.pathname = '/settings/plugins';
        mocks.installedPlugins = [{ pluginId: 'acme.alpha', title: 'Alpha', description: null, version: '1', enabled: true, source: { kind: 'npm', locator: 'a' }, install: { mode: 'copy', manifestVersion: '1' }, compatibility: { status: 'compatible', diagnostics: [] }, diagnostics: [] }];
        expect(await readManagementSegmentIds(inShell(true))).toEqual([]);
        standardCleanup();
        const screen = await renderInAppPanes(inShell(false)(React.createElement(PluginSettingsHomeScreen)));
        expect(screen.findByTestId('settings.plugins.management.view:installed')).toBeNull();
        expect(screen.findByTestId('settings.plugins.management.view:discover')).toBeNull();
        expect(screen.findByTestId('settings.plugins.add')).not.toBeNull();
        await act(async () => { screen.pressByTestId('settings.plugins.browseInStore'); });
        expect(routerMock.value?.spies.push).toHaveBeenCalledWith('/plugins?view=browse');
        expect(screen.findAll(node => String(node.type) === 'InstalledPluginsSection')).toHaveLength(1);
        expect(screen.findAll(node => String(node.type) === 'DiscoverListingsSection')).toHaveLength(0);
    });

    it.each(['/settings/plugins', '/plugins'] as const)('moves the one Add into the body while %s has nothing installed, and back to the header once it has', async (pathname) => {
        mocks.pathname = pathname;
        const empty = await renderInAppPanes(React.createElement(PluginSettingsHomeScreen));
        expect(empty.findByTestId('settings.plugins.add')).toBeNull();
        const emptySection = empty.findAll(node => String(node.type) === 'InstalledPluginsSection')[0];
        expect(emptySection?.props.collectionState).toBe('empty');
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.show).mockClear();
        await act(async () => { emptySection?.props.onAdd(); });
        expect((vi.mocked(Modal.show).mock.calls.at(-1)?.[0] as { chrome?: { testID?: string } } | undefined)?.chrome?.testID).toBe('plugins.add');
        standardCleanup();
        mocks.installedPlugins = [{ pluginId: 'acme.alpha', title: 'Alpha', description: null, version: '1', enabled: true, source: { kind: 'npm', locator: 'a' }, install: { mode: 'copy', manifestVersion: '1' }, compatibility: { status: 'compatible', diagnostics: [] }, diagnostics: [] }];
        const populated = await renderInAppPanes(React.createElement(PluginSettingsHomeScreen));
        expect(populated.findByTestId('settings.plugins.add')).not.toBeNull();
    });

    it('keeps the header Add on Browse while nothing is installed, where the body has no Add', async () => {
        mocks.pathname = '/plugins';
        mocks.activeView = 'discover';
        const screen = await renderInAppPanes(React.createElement(PluginSettingsHomeScreen));
        expect(screen.findByTestId('settings.plugins.add')).not.toBeNull();
    });

    it('opens the Store Plugins kind page (view=kind&kind=plugin) on Browse, as view=browse does', async () => {
        mocks.pathname = '/plugins';
        mocks.params = { view: 'kind', kind: 'plugin' };
        await renderInAppPanes(React.createElement(PluginSettingsHomeScreen));
        expect(mocks.setActiveView).toHaveBeenCalledWith('discover');
    });

    it('keeps Settings management visible during a legacy Browse handoff', async () => {
        mocks.activeView = 'discover';
        mocks.params = { view: 'browse', source: 'source-one', plugin: 'exact.plugin', itemId: '@exact/package', version: '1.2.3' };
        const screen = await renderInAppPanes(React.createElement(PluginSettingsHomeScreen));
        expect(screen.findAll(node => String(node.type) === 'InstalledPluginsSection')).toHaveLength(1);
        expect(screen.findAll(node => String(node.type) === 'DiscoverListingsSection')).toHaveLength(0);
        expect(routerMock.value?.spies.replace).toHaveBeenCalledWith('/plugins?view=browse&plugin=exact.plugin&source=source-one&itemId=%40exact%2Fpackage&version=1.2.3');
    });

    it('keeps the single installed-plugins search on the page beside the navigation-only Plugins column', async () => {
        const { AppShellColumnContext } = await import('@/components/navigation/shell/appRail/appShellColumnContext');
        const { setPluginsInstalledQuery } = await import('./model/pluginsInstalledSearch');
        mocks.pathname = '/plugins';
        mocks.installedPlugins = [
            { pluginId: 'acme.alpha', title: 'Alpha', description: null, version: '1', enabled: true, source: { kind: 'npm', locator: 'a' }, install: { mode: 'copy', manifestVersion: '1' }, compatibility: { status: 'compatible', diagnostics: [] }, diagnostics: [] },
            { pluginId: 'acme.beta', title: 'Beta', description: null, version: '1', enabled: true, source: { kind: 'npm', locator: 'b' }, install: { mode: 'copy', manifestVersion: '1' }, compatibility: { status: 'compatible', diagnostics: [] }, diagnostics: [] },
        ];
        const screen = await renderInAppPanes(React.createElement(
            AppShellColumnContext.Provider,
            { value: { present: true, columnVisible: true } },
            React.createElement(PluginSettingsHomeScreen),
        ));
        expect(screen.findByTestId('settings.plugins.marketplace.installed.search')).not.toBeNull();
        await act(async () => { setPluginsInstalledQuery('bet'); });
        const installedSection = screen.findAll((node) => typeof node.props?.onNavigateToPlugin === 'function')[0];
        expect(installedSection?.props.installedPlugins.map((entry: { pluginId: string }) => entry.pluginId)).toEqual(['acme.beta']);
        await act(async () => { setPluginsInstalledQuery(''); });
    });

    it('opens a plugin in the details pane by naming it in the route, keeping the collection mounted', async () => {
        const screen = await renderInAppPanes(React.createElement(PluginSettingsHomeScreen));
        const installedSection = screen.findAll((node) => typeof node.props?.onNavigateToPlugin === 'function')[0];
        await act(async () => { installedSection?.props.onNavigateToPlugin('acme.plugin'); });
        expect(routerMock.value?.spies.setParams).toHaveBeenCalledWith({ plugin: 'acme.plugin', source: undefined });
        expect(routerMock.value?.spies.push).not.toHaveBeenCalled();
    });

    it('shows the plugin the route names in the shared details pane, and closing clears it', async () => {
        mocks.params = { plugin: 'acme.plugin' };
        const screen = await renderInAppPanes(React.createElement(PluginSettingsHomeScreen));
        const pane = screen.findByTestId('settings.plugins.detailPane');
        expect(pane).not.toBeNull();
        const detail = screen.findAll((node) => (node.type as unknown) === 'PluginDetailView')[0];
        expect(detail?.props.pluginId).toBe('acme.plugin');
        // The collection beside it marks the same plugin as the open one.
        const installedSection = screen.findAll((node) => typeof node.props?.onNavigateToPlugin === 'function')[0];
        expect(installedSection?.props.selectedPluginId).toBe('acme.plugin');
        await screen.pressByTestIdAsync('settings.plugins.detailPane.openAsPage');
        expect(routerMock.value?.spies.push).toHaveBeenCalledWith(expect.objectContaining({
            pathname: '/(app)/settings/plugins/[pluginId]', params: { pluginId: 'acme.plugin' },
        }));
        await act(async () => { screen.pressByTestId('settings.plugins.detailPane.header.close'); });
        expect(routerMock.value?.spies.setParams).toHaveBeenCalledWith({ plugin: undefined, source: undefined });
    });

    it.each(['phone', 'tablet'] as const)('opens a Browse listing as a page on its addressed Machine (%s)', async device => {
        mocks.pathname = '/plugins';
        mocks.activeView = 'discover';
        mocks.deviceType = device;
        const machine = JSON.stringify({ serverId: 'server-b', machineId: 'machine-b' });
        const listing = { sourceId: 'source-one', pluginId: 'exact.plugin', itemId: '@exact/package', version: '1.2.3' };
        mocks.params = device === 'phone' ? { view: 'browse', machine }
            : { view: 'browse', machine, source: listing.sourceId, plugin: listing.pluginId,
                itemId: listing.itemId, version: listing.version };
        const screen = await renderInAppPanes(React.createElement(PluginSettingsHomeScreen));
        if (device === 'phone') {
            const browse = screen.findAll(node => String(node.type) === 'DiscoverListingsSection')[0];
            await act(async () => { browse?.props.onOpenListing({ ...listing, id: listing.pluginId }); });
        } else {
            await screen.pressByTestIdAsync('settings.plugins.detailPane.openAsPage');
        }
        expect(routerMock.value?.spies.push).toHaveBeenCalledWith({
            pathname: '/(app)/plugins/listing', params: { ...listing, machine },
        });
    });

    it("opens the pane's plugin as a page on the Machine its address names", async () => {
        const machine = JSON.stringify({ serverId: 'server-a', machineId: 'machine-a' });
        mocks.params = { plugin: 'acme.plugin', machine };
        const screen = await renderInAppPanes(React.createElement(PluginSettingsHomeScreen));
        await screen.pressByTestIdAsync('settings.plugins.detailPane.openAsPage');
        expect(routerMock.value?.spies.push).toHaveBeenCalledWith(expect.objectContaining({ params: { pluginId: 'acme.plugin', machine } }));
    });

    it('keeps a review closed from the open plugin pane waiting in that pane, not behind it', async () => {
        // Update was pressed in the plugin's pane; its review opened there and the person closed it unanswered.
        mocks.params = { plugin: 'acme.plugin' };
        mocks.pluginActionApproval = { approvalId: 'approval-1', approvalPending: true, serverId: 'server-1', approvalSummary: null };
        const { Modal } = await import('@/modal');
        const screen = await renderInAppPanes(React.createElement(PluginSettingsHomeScreen));
        const presented = vi.mocked(Modal.show).mock.calls.filter(([config]) => config.chrome?.testID === 'approvals.in-place.modal');
        expect(presented).toHaveLength(1);
        await act(async () => { presented[0]![0].onRequestClose?.(); });
        // The waiting line is offered in the pane the person is reading, once; the page behind it stays quiet.
        const detail = screen.findAll((node) => (node.type as unknown) === 'PluginDetailView')[0];
        expect(detail?.props.approvalReview?.waiting).toBe(true);
        expect(screen.findByTestId('settings.plugins.approvalWaiting')).toBeNull();
    });

    it('opens a plugin as its own page where there is no side pane (phones)', async () => {
        mocks.deviceType = 'phone';
        const screen = await renderInAppPanes(React.createElement(PluginSettingsHomeScreen));
        const installedSection = screen.findAll((node) => typeof node.props?.onNavigateToPlugin === 'function')[0];
        await act(async () => { installedSection?.props.onNavigateToPlugin('acme.plugin'); });
        expect(screen.findByTestId('settings.plugins.detailPane.header')).toBeNull();
        expect(routerMock.value?.spies.push).toHaveBeenCalledWith(expect.objectContaining({
            params: expect.objectContaining({ pluginId: 'acme.plugin' }),
        }));
    });

    it('reaches Development and Diagnostics as their own addressable routes', async () => {
        const screen = await renderInAppPanes(React.createElement(PluginSettingsHomeScreen));

        screen.pressByTestId('settings.plugins.development');
        screen.pressByTestId('settings.plugins.diagnostics');

        expect(routerMock.value?.spies.push.mock.calls.map(([route]) => route)).toEqual([
            '/settings/plugins/development',
            '/settings/plugins/diagnostics',
        ]);
        // Navigating away from the two primary tasks must not silently retarget
        // the tab owner, which still answers only Installed and Discover.
        expect(mocks.setActiveView).not.toHaveBeenCalled();
    });
});
