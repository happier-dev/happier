import * as React from 'react';
import { RefreshControl, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HAPPIER_PAGE_METRICS, useHappierCollectionLayout } from '@happier-dev/plugin-ui/presentation';

import { Redirect, Stack, useLocalSearchParams, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { managedMachineEnrolledDetailId } from '@/components/settings/machines/managed/managedCreationPresentation';
import { machineCollectionHref } from '@/components/settings/machines/collection/machineCollectionModel';
import { useMachinesDoor } from './machinesDoor';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useManagedEnrolledMachine, useManagedMachineHeaderIdentity } from '@/components/settings/machines/managed/ManagedMachineSections';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldItem } from '@/components/ui/forms/FieldItem';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { useMachinePageInventoryAttentionCount, useMachinePageTabCounts } from './machinePageTabCounts';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Modal } from '@/modal';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { sync } from '@/sync/sync';
import { t } from '@/text';
import { runRefreshDiagnosticAction } from '@/utils/system/userInteractionDiagnostics';
import { useDeviceType } from '@/utils/platform/responsive';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

import { MachineWorkingCountsProvider } from '../work/machineWorkingCounts';
import { MachineArrivalHardening } from '../add/MachineArrivalHardening';
import { MachinePageHeader } from './MachinePageHeader';
import { MACHINE_PAGE_COLUMN, MachinePageListHostContext, MachinePageStateContext, type MachinePageState } from './machinePageContext';
import { useMachinePageScroll } from './machinePageScroll';
import { readRememberedMachinePageTab, rememberMachinePageTab } from './machinePageTabMemory';
import { isMachinePageTabPushed, isMachinePageTabRoot, machinePageTabQuery, machinePageTabRouteParams } from './machinePageTabQuery';
import { MACHINE_PAGE_TABS, machinePagePluginTabEntry, machinePageTabEntryKey, resolveMachinePageTab, type MachinePageTabEntry } from './machinePageTabs';
import { MachinePagePluginPagesProvider, useMachinePagePluginCatalog, type MachinePagePluginCatalog } from './useMachinePagePluginCatalog';
import { useAppShellPluginUiProjection } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { PluginPageLaunchInputScope, usePluginPageDestinationHandler } from '@/components/plugins/pages/pluginPageNavigation';
import type { PluginPage } from '@/components/plugins/pages/pluginPages';
import {
    PluginSurfaceDestinationNavigationBindingProvider,
    usePluginSurfaceDestinationNavigationBinding,
    usePluginSurfaceDestinationNavigationBindingForScope,
    useRegisterPluginSurfaceDestinationNavigationOwner,
} from '@/components/plugins/surfaces/pluginSurfaceDestinationNavigation';
import { MachineResourcesAskBlock } from '@/components/machines/resources/ask/MachineResourcesAskBlock';
import { MachinePageTabBodies } from './MachinePageTabBodies';
import { MachinePagePinnedBarContext, MachinePagePinnedBarHost, createMachinePagePinnedBarSlot } from './machinePagePinnedBar';
import type { MachinePageTabId, MachinePageTabParams, MachinePageTabBarAccessoryProps } from './machinePageTabQuery';
import { useMachinePageTarget, type MachinePageTarget } from './useMachinePageTarget';
import { MachinePagePresenceProvider, useMachinePageOnline } from './machinePagePresence';
import { useActiveServerAccountScope, useSetting } from '@/sync/domains/state/storage';
import { useMountedScopeActionCommand } from '@/components/approvals/useMountedScopeActionCommand';
import { isMobileWorkspaceCockpitEnabled } from '@/components/workspaceCockpit/mobileWorkspaceExperience';
import { selectMachineNavigationItem, useMachinePageNavigation } from './machineNavigation';
import { resolveMachineNavigationCustomizer } from './machineNavigationCustomizer';
import { MachinePhonePageStrip } from './MachinePhonePageStrip';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { NavigationBackChromeProvider, useNavigationBackControl } from '@/components/ui/layout/NavigationBackChrome';
import { usePageBackControl } from '@/components/ui/layout/usePageBackControl';
import { safeRouterBack } from '@/utils/navigation/safeRouterBack';
import { MachineNotFoundPage } from './MachineNotFoundPage';
import { machinesIndexHref } from './machinePageHref';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { isForeignMachineLocked } from '@/sync/domains/machines/canManageMachine';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { describeMachineLockedReason } from '@/utils/sessions/machineDisplayNames';

const styles = StyleSheet.create(() => ({
    // The tab strip is the one divider between the identity and the tab's body: the same breath above and below it,
    // so a body that opens with a sentence (Guard) or a sheet (Overview) never touches the strip.
    tabsGroup: {
        paddingVertical: HAPPIER_PAGE_METRICS.pageTabsGapPx,
    },
    phoneBodyGap: {
        height: HAPPIER_PAGE_METRICS.pageTabsGapPx,
    },
    tabBar: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        flexWrap: 'wrap',
        gap: 12,
    },
    // The fitting tabs span whatever width they get; their own track is their basis, so a tab's accessory
    // (Storage's age and scope, Overview's range) shares the strip's line and wraps beneath only when both don't fit.
    tabs: {
        flexGrow: 1,
        flexShrink: 1,
    },
    ownedScroll: {
        flex: 1,
        minHeight: 0,
    },
    renameActions: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 8,
    },
}));

/**
 * One machine's page (R1, R2), the same in both doors: its header, the tabs that exist (Overview
 * alone draws no bar), then the active tab's body. The tab is the route's `tab` query, switched in
 * place without a history entry; an absent `tab` returns to the tab last open on this machine.
 */
export function MachinePageScreen() {
    const target = useMachinePageTarget('facts');
    return (
        <MachinePagePresenceProvider serverId={target.serverId} machineId={target.machineId}>
            <MachinePageContent target={target} />
        </MachinePagePresenceProvider>
    );
}

function MachinePageContent({ target }: Readonly<{ target: MachinePageTarget }>) {
    const door = useMachinesDoor();
    const router = useRouter();
    const routeParams = useLocalSearchParams<Record<string, string>>();
    const { machine, machineId, serverId } = target;
    const foreignLocked = isForeignMachineLocked(machine);

    // A machine Happier created reads as what it is: its provider's mark, where it came from, and its
    // observed power and kind. Reuse target's shared read so the page does not subscribe twice.
    const fallbackManagedEnrolled = useManagedEnrolledMachine(
        target.managedEnrolled ? { enrolledMachineId: undefined, serverId } : { enrolledMachineId: machineId || undefined, serverId },
    );
    const managedEnrolled = target.managedEnrolled ?? fallbackManagedEnrolled;
    const enrolledDetailId = managedEnrolled.machine ? managedMachineEnrolledDetailId(managedEnrolled.machine, Boolean(machine)) : undefined;

    // Consume the creation handoff once the enrolled Machine page can present it. A later visit uses the ordinary URL.
    const arrivalTarget = JSON.stringify([serverId, machineId]);
    const arriving = routeParams.arrival === '1' && Boolean(machine && !target.namePending)
        && !(managedEnrolled.machine && !enrolledDetailId);
    const [arrival, setArrival] = React.useState<string | null>(null);
    React.useEffect(() => {
        if (!arriving) return;
        setArrival(arrivalTarget);
        router.setParams({ arrival: undefined });
    }, [arriving, arrivalTarget, router]);

    const [refreshKey, bumpRefreshKey] = React.useReducer((value: number) => value + 1, 0);
    const reload = React.useCallback(async () => {
        bumpRefreshKey();
        await sync.refreshMachines({ serverId, machineId });
    }, [machineId, serverId]);
    const [isRefreshing, setIsRefreshing] = React.useState(false);
    const handleRefresh = React.useCallback(async () => {
        setIsRefreshing(true);
        try {
            await runRefreshDiagnosticAction({ action: 'pull_to_refresh', screen: 'machine_detail' }, reload);
        } finally {
            setIsRefreshing(false);
        }
    }, [reload]);

    const rename = useMachineRenameDraft(target);

    // The core tabs, then each admitted plugin Machine page (plan 30 §3.7) from the Account's declaration catalog.
    const pluginCatalog = useMachinePagePluginCatalog(target);
    const pluginPages = pluginCatalog.pluginPages;
    // Plugin pages stand before Security and Settings (machine-surfaces-1204).
    const tabs = React.useMemo((): readonly MachinePageTabEntry[] => {
        if (pluginPages.length === 0) return MACHINE_PAGE_TABS;
        const at = MACHINE_PAGE_TABS.findIndex(entry => entry.id === 'security');
        return [
            ...MACHINE_PAGE_TABS.slice(0, at),
            ...pluginPages.map(page => machinePagePluginTabEntry({ pluginId: page.pluginId, localId: page.localId,
                label: page.label, icon: page.icon, disabledReason: page.disabledReason })),
            ...MACHINE_PAGE_TABS.slice(at),
        ];
    }, [pluginPages]);
    // An explicit tab in the link wins; otherwise the tab last open on this machine this session.
    const remembered = !routeParams.tab && machineId ? readRememberedMachinePageTab({ serverId, machineId }) : null;
    const tab = React.useMemo(() => resolveMachinePageTab(
        routeParams.tab ? routeParams : remembered ? machinePageTabQuery(remembered) : {}, tabs,
    ), [remembered, routeParams, tabs]);
    const setTabParams = React.useCallback((next: MachinePageTabParams) => {
        // A tab is view state of this page: switching it replaces the query, not the history.
        router.setParams(machinePageTabRouteParams(next));
    }, [router]);
    const selectTab = React.useCallback((key: string) => {
        const entry = tabs.find(candidate => machinePageTabEntryKey(candidate) === key);
        if (entry) setTabParams(entry.parseParams({ tab: entry.id }));
    }, [setTabParams, tabs]);

    // The page header names the machine, so the native header keeps a plain, empty title. Hosted in
    // a Machines collection, the collection owns the navigation chrome: no second header.
    const hostedInCollection = useHappierCollectionLayout() !== null;
    const deviceType = useDeviceType();
    const phone = deviceType === 'phone';
    // A phone's Machine page hides the native header, so it draws its way back to Machines on its own line above the
    // header (R2). A Back the page inherits (the Settings door's) keeps its place; a wide page beside its list has none.
    const inheritedBack = useNavigationBackControl();
    const goToMachines = React.useCallback(() => safeRouterBack({ router, fallbackHref: machinesIndexHref(door) }), [router, door]);
    const phoneBack = usePageBackControl('machine-page-back', goToMachines);
    // The header draws it on its Back line above the name, which "⋯" ends when it is the header's only control (lab b6/390).
    const headerBack = phone && !inheritedBack ? phoneBack : null;
    const withHeaderBack = React.useCallback((header: React.ReactNode) => headerBack
        ? <NavigationBackChromeProvider control={headerBack}>{header}</NavigationBackChromeProvider> : header, [headerBack]);
    const cockpit = isMobileWorkspaceCockpitEnabled({ deviceType, mobileWorkspaceExperience: useSetting('mobileWorkspaceExperienceV1') });
    const scope = useActiveServerAccountScope(serverId);
    // Every tab is a page the column Action selects; a folded tab is never in the bar and opens under its parent,
    // which the bar shows selected.
    const navigation = useMachinePageNavigation({ serverId, machineId, scope, tabs, activeId: machinePageTabEntryKey(tab.entry),
        parentId: tab.entry.parent, phone, presented: Boolean(machine) && !foreignLocked && !(managedEnrolled.machine && !enrolledDetailId), selectTab });
    const executeNavigation = useMountedScopeActionCommand(scope);
    const onSelectPage = React.useCallback((id: string) => selectMachineNavigationItem(executeNavigation, navigation.model, id),
        [executeNavigation, navigation.model]);
    const customize = React.useCallback(() => fireAndForget(import('@/components/ui/navigation/NavigationPlacementCustomizer').then(({ DetailNavigationCustomizer }) => {
        Modal.show({ component: DetailNavigationCustomizer,
            props: resolveMachineNavigationCustomizer({ items: navigation.model.items, device: phone ? 'phone' : 'desktop' }) });
    }), { tag: 'MachinePageScreen.customize' }), [navigation.model.items, phone]);
    const inventoryAttention = useMachinePageInventoryAttentionCount(serverId, machineId, scope?.accountId ?? null);
    const headerBackTitle = t('machine.back');
    const screenOptions = React.useMemo(() => ({
        // A phone draws its own way back on its line above the header (R2), so it hides the header it replaces.
        headerShown: !hostedInCollection && !phone,
        headerTitle: '',
        headerBackTitle,
    } as const), [headerBackTitle, hostedInCollection, phone]);

    const publishInventoryAttention = inventoryAttention.publish;
    const startRename = rename.start;
    const pageState = React.useMemo((): MachinePageState => ({ target, managedEnrolled, refreshKey, reload,
        onInventoryAttentionCountChange: publishInventoryAttention, onRename: startRename }),
        [managedEnrolled, publishInventoryAttention, refreshKey, reload, target, startRename]);
    // One scroller for every tab and every page a tab pushes: a pushed page opens at its top (FA1 #9).
    const scroll = useMachinePageScroll(tab.params);
    // A phone pins a page's decision above the floating tab bar (MR10); a wide page keeps it in flow.
    const [pinnedBar] = React.useState(createMachinePagePinnedBarSlot);
    const barAccessoriesInBar = tabs.length > 1 && !phone;
    const machineName = target.machineSentenceName;
    const tabBody = React.useMemo(() => ({ serverId, machineId, machineName, setParams: setTabParams }),
        [machineId, machineName, serverId, setTabParams]);
    // A wide page draws the tab's accessory at the end of the tab bar (lab `rv` O); a phone keeps it in the body.
    const BarAccessory = barAccessoriesInBar ? tab.entry.BarAccessory : undefined;
    // On a phone a page a tab pushes (a service, a category, one process) is its own screen (lab `services/detailp`):
    // its way back, name and facts own the top, with no Machine header or tabs above them.
    const pushedOnPhone = phone && isMachinePageTabPushed(tab.params);
    const machineReady = Boolean(machine) && !target.namePending && !(managedEnrolled.machine && !enrolledDetailId);
    const pagePresented = useLayoutPresentationActive();
    React.useEffect(() => {
        if (pagePresented && machineReady && machineId && routeParams.tab === tab.params.id) {
            rememberMachinePageTab({ serverId, machineId }, tab.params);
        }
    }, [machineId, machineReady, pagePresented, routeParams.tab, serverId, tab.params]);
    const chrome = React.useMemo(() => {
        if (!machineReady) return null;
        return pushedOnPhone ? <>{rename.editor}</> : (
            <>
                {withHeaderBack(<ManagedMachinePageHeader target={target} managedEnrolled={managedEnrolled} renaming={rename.saving} onRename={rename.start} tab={tab.entry.id} />)}
                {arrival === arrivalTarget ? <MachineArrivalHardening key={arrivalTarget} testID="machine-page.arrival-hardening"
                    serverId={serverId} machineId={machineId} machineName={machineName} /> : null}
                {/* The phone's tabs sit in the bar below, so the header keeps the strip's breath over whatever the tab opens with. */}
                {cockpit ? <><MachinePhonePageStrip model={navigation.model} onSelect={onSelectPage} /><View style={styles.phoneBodyGap} /></> : tabs.length > 1 ? (
                    <MachinePageTabBar navigation={navigation} serverId={serverId} machineId={machineId}
                        machineName={target.machineName} isShared={machine?.isShared === true} inventoryAttentionCount={inventoryAttention.count}
                        onSelectPage={onSelectPage} customize={customize}
                        accessory={BarAccessory ? <MachinePageBarAccessory Component={BarAccessory} serverId={serverId} machineId={machineId}
                            params={tab.params} setParams={setTabParams} /> : null} />
                ) : null}
                {rename.editor}
            </>
        );
    }, [BarAccessory, arrival, arrivalTarget, cockpit, customize, inventoryAttention.count, machineId, machineName,
        machineReady, managedEnrolled, navigation, onSelectPage, pushedOnPhone, rename.editor, rename.saving,
        rename.start, serverId, setTabParams, tab.entry.id, tab.params, tabs.length, target, withHeaderBack]);
    const refreshControl = React.useMemo(
        () => <RefreshControl refreshing={isRefreshing} onRefresh={handleRefresh} />,
        [handleRefresh, isRefreshing],
    );
    const listHost = React.useMemo(() => ({ chrome, refreshControl }), [chrome, refreshControl]);

    if (managedEnrolled.machine && !enrolledDetailId) {
        return <Redirect href={machineCollectionHref({ kind: 'managed', managedId: managedEnrolled.machine.id,
            serverId: managedEnrolled.serverId }, door) as never} />;
    }

    if (!machine && !target.isHydratingMachine) return <MachineNotFoundPage />;

    if (!machine || target.namePending) {
        // The page keeps its identity while the machine loads: the same header with a placeholder name, then the
        // loading state where the sections would be. A Machine whose name is still opening stays here too, so its
        // tabs and sections land once, under the name the page keeps, and nothing moves.
        return (
            <>
                <Stack.Screen options={screenOptions} />
                <ItemList pageColumn={MACHINE_PAGE_COLUMN}>
                    {withHeaderBack(<MachinePageHeader target={target} managedIdentity={null} renaming={false} onRename={rename.start} tab={tab.entry.id} />)}
                    <ItemGroup surface="none">
                        <SurfaceStateCard testID="machine-detail-loading" kind="loading" title={t('common.loading')} />
                    </ItemGroup>
                </ItemList>
            </>
        );
    }

    if (foreignLocked) {
        // Somebody else's machine this person can't open answers none of its tabs, so the page is its identity and why.
        return (
            <>
                <Stack.Screen options={screenOptions} />
                <ItemList pageColumn={MACHINE_PAGE_COLUMN} refreshControl={refreshControl}>
                    {withHeaderBack(<ManagedMachinePageHeader target={target} managedEnrolled={managedEnrolled} renaming={rename.saving} onRename={rename.start} tab={tab.entry.id} />)}
                    <ItemGroup surface="none"><MachineLockedState machine={machine} serverId={serverId} /></ItemGroup>
                    {rename.editor}
                </ItemList>
            </>
        );
    }

    // A page that is too long to mount whole (Storage's Suggestions) draws its own virtualized scroller and leads it with this chrome.
    const ownsScroll = tab.entry.ownsScroll?.(tab.params) === true;
    const bodies = (
        <MachinePageTabBodies
            tabs={tabs}
            active={tab}
            body={tabBody}
            barAccessoriesInBar={barAccessoriesInBar}
            // Ask an agent closes every Resources tab's root (plan 60 AGW-11), never a page the tab pushes. Overview places it
            // before its machine sections, Setup before its Sign-ins, whose rows land last, and Settings before This machine,
            // whose Remove is last; each draws it itself.
            footer={<MachineResourcesAskBlock serverId={serverId} machineId={machineId} machineName={target.machineSentenceName}
                presentation={tab.entry.id === 'processes' || tab.entry.id === 'services' ? 'compact' : 'composer'}
                subject={tab.entry.id === 'setup' || tab.entry.id === 'security' ? tab.entry.id : 'resources'} />}
            footerShown={tab.entry.id !== 'overview' && tab.entry.id !== 'setup' && tab.entry.id !== 'settings' && tab.entry.id !== 'tools' && tab.entry.id !== 'plugin' && isMachinePageTabRoot(tab.params)}
            scrollOwned={ownsScroll}
        />
    );
    return (
        <MachinePagePluginScope catalog={pluginCatalog}>
        <MachinePageStateContext.Provider value={pageState}>
        <MachineWorkingCountsProvider>
            <Stack.Screen options={screenOptions} />
            {ownsScroll ? (
                // The page draws its own page list (`VirtualizedItemList`) in the height the page has.
                <MachinePageListHostContext.Provider value={listHost}>
                    <View style={styles.ownedScroll}>{bodies}</View>
                </MachinePageListHostContext.Provider>
            ) : (
                <MachinePagePinnedBarContext.Provider value={phone ? pinnedBar : null}>
                <View style={styles.ownedScroll}>
                <ItemList
                    ref={scroll.ref}
                    onScroll={scroll.onScroll}
                    scrollEventThrottle={64}
                    // A created machine's receipt columns share the wide column too.
                    pageColumn={MACHINE_PAGE_COLUMN}
                    refreshControl={refreshControl}
                    keyboardShouldPersistTaps="handled"
                >
                    {chrome}
                    {bodies}
                </ItemList>
                {phone ? <MachinePagePinnedBarHost slot={pinnedBar} /> : null}
                </View>
                </MachinePagePinnedBarContext.Provider>
            )}
        </MachineWorkingCountsProvider>
        </MachinePageStateContext.Provider>
        </MachinePagePluginScope>
    );
}

/** Why another Account's machine can't be opened here, with the one step this person can take themselves. */
function MachineLockedState({ machine, serverId }: Readonly<{ machine: Machine; serverId: string }>) {
    const router = useRouter();
    const title = describeMachineLockedReason(machine) ?? t('common.unavailable');
    const reason = describeMachineLockedReason(machine, 'page');
    const encryptionHelps = machine.availability?.kind === 'locked' && machine.availability.reason === 'recipient_encryption_incompatible';
    return <SurfaceStateCard testID="machine-detail-locked" kind="denied" title={title} reason={reason === title ? null : reason}
        action={encryptionHelps ? { label: t('teams.credentials.share.keyAction'), testID: 'machine-detail-locked-settings',
            onPress: () => router.push({ pathname: SETTINGS_ROUTES.accountSecurity, params: { serverId } }) } : undefined} />;
}

/** Only this tab chrome subscribes to counts; a crossing does not rerender the surrounding page. */
function MachinePageTabBar({ navigation, serverId, machineId, machineName, isShared, inventoryAttentionCount, onSelectPage,
    customize, accessory }: Readonly<{
    navigation: ReturnType<typeof useMachinePageNavigation>;
    serverId: string;
    machineId: string;
    machineName: string;
    isShared: boolean;
    inventoryAttentionCount: number | null;
    onSelectPage: (id: string) => void;
    customize: () => void;
    accessory: React.ReactNode;
}>) {
    const tabCounts = useMachinePageTabCounts(serverId, machineId, isShared, inventoryAttentionCount);
    const tabDescriptor = (item: (typeof navigation.model.items)[number]) => ({ id: item.id, label: item.title,
        disabled: Boolean(item.disabledReason), unavailableReason: item.disabledReason ?? undefined, ...tabCounts.get(item.id) });
    return (
        // In the page column like every section, so the tabs line up with the header and the sheets.
        <ItemGroup header="none" surface="none" style={styles.tabsGroup}>
            <View testID="machine-page-tabs" style={styles.tabBar}>
                <View style={styles.tabs}>
                    <SegmentedTabBar<string>
                        role="tablist"
                        segmentSizing="content"
                        overflow={{ label: t('common.more'), testID: 'machine-page-tab.more',
                            items: navigation.placements.overflow.map(tabDescriptor),
                            orderedIds: navigation.placements.ordered.map(item => item.id),
                            actions: [{ id: 'customize', label: t('navigationPlacement.customizeTabs'),
                                testID: 'machine-page-tab.more.customize', onPress: customize }] }}
                        tabs={navigation.placements.pinned.map(tabDescriptor)}
                        activeTabId={navigation.model.activeId}
                        onSelectTab={onSelectPage}
                        accessibilityLabel={machineName}
                        testIDPrefix="machine-page-tab"
                    />
                </View>
                {accessory}
            </View>
        </ItemGroup>
    );
}

function ManagedMachinePageHeader(props: Readonly<{
    target: MachinePageTarget;
    managedEnrolled: ReturnType<typeof useManagedEnrolledMachine>;
    renaming: boolean;
    onRename(): void;
    tab: MachinePageTabId;
}>) {
    const managedIdentity = useManagedMachineHeaderIdentity(props.managedEnrolled.machine, props.managedEnrolled.serverId);
    return <MachinePageHeader target={props.target} managedIdentity={managedIdentity} renaming={props.renaming} onRename={props.onRename} tab={props.tab} />;
}

function MachinePageBarAccessory(props: Omit<MachinePageTabBarAccessoryProps, 'online'> & Readonly<{
    Component: React.ComponentType<MachinePageTabBarAccessoryProps>;
}>) {
    const online = useMachinePageOnline();
    const { Component, ...body } = props;
    return <Component {...body} online={online} />;
}

/** Machine tabs can stay mounted alongside App pages, so their destination owner is local to this host. */
function MachinePagePluginScope(props: Readonly<{
    catalog: MachinePagePluginCatalog;
    children: React.ReactNode;
}>) {
    const { target, pluginPages: pages, projection, authority } = props.catalog;
    const pluginUiProjection = useAppShellPluginUiProjection(value => value.pluginUiProjection);
    const enclosingNavigation = usePluginSurfaceDestinationNavigationBinding();
    const placements = React.useMemo(() => pages.map(page => page.placement), [pages]);
    const binding = usePluginSurfaceDestinationNavigationBindingForScope({
        targetKind: 'machine', placements, projection, accountLifetime: authority,
        enclosingOpenSurface: enclosingNavigation?.openSurface,
    });
    return (
        <PluginSurfaceDestinationNavigationBindingProvider binding={binding}>
            <PluginPageLaunchInputScope pluginUiProjection={pluginUiProjection} target={target} pages={pages}>
                <MachinePageNavigationRegistration pages={pages}>
                    <MachinePagePluginPagesProvider value={pages}>{props.children}</MachinePagePluginPagesProvider>
                </MachinePageNavigationRegistration>
            </PluginPageLaunchInputScope>
        </PluginSurfaceDestinationNavigationBindingProvider>
    );
}

function MachinePageNavigationRegistration(props: Readonly<{ pages: readonly PluginPage[]; children: React.ReactNode }>) {
    const handler = usePluginPageDestinationHandler({ pages: props.pages });
    const owner = React.useMemo(() => ({ container: 'appPage' as const, handler }), [handler]);
    useRegisterPluginSurfaceDestinationNavigationOwner(owner);
    return <>{props.children}</>;
}

/** Renaming in place under the header (the header `⋯` → Rename); the draft belongs to one machine and Home. */
function useMachineRenameDraft(target: ReturnType<typeof useMachinePageTarget>): Readonly<{
    start(): void;
    saving: boolean;
    editor: React.ReactNode;
}> {
    const { machine, machineId, serverId } = target;
    const metadataExecution = useMountedActionExecution(serverId);
    const [draft, setDraft] = React.useState<{
        machineId: string; serverId: string; value: string; expectedVersion: number; expectedDisplayName: string | null;
    } | null>(null);
    const [saving, setSaving] = React.useState(false);
    const current = draft && draft.machineId === machineId && areServerProfileIdentifiersEquivalent(draft.serverId, serverId) ? draft : null;
    React.useEffect(() => {
        setDraft((value) => value && value.machineId === machineId && areServerProfileIdentifiersEquivalent(value.serverId, serverId) ? value : null);
    }, [machineId, serverId]);

    const start = React.useCallback(() => {
        if (!machine || !machineId || saving) return;
        const expectedDisplayName = machine.metadata?.displayName ?? null;
        setDraft({ machineId, serverId, value: expectedDisplayName ?? '', expectedVersion: machine.metadataVersion, expectedDisplayName });
    }, [machine, machineId, saving, serverId]);

    const save = async () => {
        if (!machine || !machineId || !current || saving || target.isServerSwitching) return;
        const saved = current;
        setSaving(true);
        try {
            const execution = await metadataExecution.execute('machines.metadata.update', {
                serverId, machineId, expectedVersion: saved.expectedVersion,
                expectedFields: { displayName: saved.expectedDisplayName },
                patch: { displayName: saved.value.trim() || null },
            });
            if (!execution.ok) throw new Error(resolveActionExecutionErrorMessage(execution, t('machine.renameFailed')));
            setDraft((value) => value === saved ? null : value);
        } catch (error) {
            Modal.alert(t('common.error'), error instanceof Error ? error.message : t('machine.renameFailed'));
            await sync.refreshMachines({ serverId, machineId });
        } finally {
            setSaving(false);
        }
    };

    const editor = current && machine ? (
        <ItemGroup>
            <SectionContentRow>
                <FieldItem label={t('machine.renameTitle')} supportingText={t('machine.renameDescription')}>
                    <FieldTextInput
                        testID="machine-detail-name-input"
                        autoFocus
                        accessibilityLabel={t('machine.renameTitle')}
                        value={current.value}
                        placeholder={machine.metadata?.host || t('machine.renamePlaceholder')}
                        editable={!saving}
                        onChangeText={(value) => setDraft((previous) => previous ? { ...previous, value } : previous)}
                        onSubmitEditing={save}
                    />
                </FieldItem>
            </SectionContentRow>
            <SectionContentRow>
                <View style={styles.renameActions}>
                    <RoundButton testID="machine-detail-name-save" size="small" title={t('common.save')} loading={saving}
                        disabled={saving || target.isServerSwitching} action={save} />
                    <RoundButton testID="machine-detail-name-cancel" size="small" display="secondary" title={t('common.cancel')}
                        disabled={saving} onPress={() => setDraft(null)} />
                </View>
            </SectionContentRow>
        </ItemGroup>
    ) : null;

    return { start, saving, editor };
}
