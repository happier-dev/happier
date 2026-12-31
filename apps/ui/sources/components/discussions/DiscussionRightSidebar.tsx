import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { Modal } from '@/modal';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { resolveDiscussionNavigationCustomizer } from '@/components/workspaceCockpit/discussion/discussionNavigationCustomizer';
import { DiscussionPhonePageStrip } from '@/components/navigation/mobile/chrome/bars/DiscussionCockpitTabBar';

import { AppPaneScopeHost } from '@/components/appShell/panes/AppPaneScopeHost';
import { useAppPaneScope, type AppPaneScopeApi } from '@/components/appShell/panes/hooks/useAppPaneScope';
import type { PaneScopeState } from '@/components/appShell/panes/model/appPaneReducer';
import { buildDetailsWorkspaceStateView } from '@/components/appShell/panes/details/workspace/detailsWorkspaceSelectors';
import { useDestinationPaneScopeId } from '@/components/appShell/workspace/DestinationInstanceHost';
import { useMountedScopeActionCommand } from '@/components/approvals/useMountedScopeActionCommand';
import { sessionPanelKeyboardCommands } from '@/keyboard/commands';
import { useRightSidebarKeyboardCommands } from '@/components/appShell/rightSidebar/useRightSidebarKeyboardCommands';
import { DetailsSplitWorkspace } from '@/components/appShell/panes/details/workspace/DetailsSplitWorkspace';
import { DETAILS_TAB_STRIP_METRICS } from '@/components/appShell/panes/details/header/detailsTabHeaderMetrics';
import { PhoneDetailsStartContext } from '@/components/appShell/panes/details/PhoneDetailsStartSheet';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { Icon } from '@/components/ui/icons/Icon';
import { t } from '@/text';
import { DetailsSurfaceHost } from '@/components/appShell/panes/details/surfaces/DetailsSurfaceHost';
import { createDetailsSurfacePaneCallbacks } from '@/components/appShell/panes/details/surfaces/detailsSurfaceRegistry';
import { createWorkflowDetailsSurfaceRenderers } from '@/components/workflows/run/WorkflowStartDetails';
import { createExecutionRunDetailsSurfaceRenderers } from '@/components/sessions/runs/launcher/executionRunDetailsSurfaceRenderers';
import { DiscussionWorkflowStartDetails } from './DiscussionWorkflowStartDetails';
import { usePaneActionRailRightPaneHiddenByDetails } from '@/components/appShell/panes/PaneActionRailContext';
import type { PaneBuiltinAdapter, PaneRightSidebarAdapter, PaneSurfaceScope } from '@/components/appShell/panes/types';
import { RightSidebarActionRail } from '@/components/appShell/rightSidebar/RightSidebarActionRail';
import { RightSidebarPaneHeader } from '@/components/appShell/rightSidebar/RightSidebarPaneHeader';
import { createPhoneDetailsBandStore, PhoneDetailsBand, PhoneDetailsTabPage } from '@/components/appShell/panes/details/phoneDetailsBand';
import { isPluginDetailsDestinationResourceCandidate } from '@/components/appShell/panes/details/workspace/pluginDetailsDestinationResource';
import { PaneHeaderSlotProvider, PaneHeaderSlotScope } from '@/components/appShell/panes/paneHeaderSlot';
import { toggleRightSidebarTab, usePublishRightSidebarActions } from '@/components/appShell/rightSidebar/rightSidebarActions';
import {
    getRightSidebarTabLabel,
    resolveRightSidebarTabSelection,
} from '@/components/appShell/rightSidebar/rightSidebarTabRegistry';
import { useDetailNavigationItems } from '@/components/appShell/rightSidebar/useDetailNavigationItems';
import type { DetailNavigationItem } from '@/components/appShell/rightSidebar/detailNavigationItems';
import { DiscussionNavigationContext, DISCUSSION_DESKTOP_NAVIGATION_ADDRESS, discussionSurfaceForItem,
    useDiscussionNavigation, selectDiscussionNavigationItem,
} from '@/components/workspaceCockpit/discussion/discussionNavigation';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useAppShellPluginUiProjection } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { createPluginDetailsDestinationSurfaceRenderer } from '@/components/appShell/panes/details/surfaces/pluginDetailsDestination';
import { resolvePluginUiRuntimeFormFactor } from '@/components/appShell/panes/layout/resolveMultiPaneDeviceType';
import { useDeviceType } from '@/utils/platform/responsive';
import { SurfaceStateSizeProvider, useSurfaceStateSize } from '@/components/ui/surfaces/surfaceStateSize';
import { SidePaneBodyProvider } from '@/components/ui/lists/listPresentation';
import { PluginSurfaceFocusEligibilityProvider, useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useFloatingChromeClearance } from '@/components/ui/layout/useFloatingChromeClearance';
import type { DiscussionMobileSurface } from '@/components/workspaceCockpit/discussion/discussionCockpitState';
import { resolveDiscussionMobileSurfaces } from '@/components/workspaceCockpit/discussion/discussionMobileSurfaces';
import { registerCoveredDiscussion } from './coveredDiscussion';
import { buildDiscussionPaneScopeId } from './discussionPaneScope';
import { useDiscussionTitles } from './useDiscussionTitles';
import {
    createDiscussionRightSidebarPanelsStore,
    DiscussionPhoneDetailsPresentedContext,
    DiscussionRightSidebarPanelsContext,
    type DiscussionRightSidebarPanelsStore,
    type DiscussionRightSidebarTabId,
} from './discussionRightSidebarPanels';

const DISCUSSION_WORKFLOW_RENDERERS = createWorkflowDetailsSurfaceRenderers({
    owner: 'workspace', renderStart: input => <DiscussionWorkflowStartDetails input={input} />,
});
const DISCUSSION_DETAILS_SCOPE = Object.freeze({ kind: 'global' as const });

/** The same Details workspace owns Start placement, retained tabs and in-place Run replacement. */
const EMPTY_DISCUSSION_PANE_TAB_STATE: Readonly<Record<string, unknown>> = Object.freeze({});
const CLOSED_DISCUSSION_NON_DETAILS_PANE = Object.freeze({
    isOpen: false,
    activeTabId: null,
    selectedDestination: null,
    tabState: EMPTY_DISCUSSION_PANE_TAB_STATE,
});
const selectDiscussionDetailsRawState = (scope: PaneScopeState | null) => scope?.details ?? null;

function DiscussionDetailsPane(props: Readonly<{
    scopeId: string; serverId?: string | null; discussionId?: string;
    surfaceScope?: Extract<PaneSurfaceScope, { targetKind: 'app' }>;
}>) {
    const pane = useAppPaneScope(props.scopeId, selectDiscussionDetailsRawState);
    const detailsView = React.useMemo(
        () => (pane.scopeState ? buildDetailsWorkspaceStateView(pane.scopeState) : null),
        [pane.scopeState],
    );
    const detailsPaneApi = React.useMemo<AppPaneScopeApi>(() => ({
        ...pane,
        scopeState: detailsView ? {
            mainHidden: false,
            right: CLOSED_DISCUSSION_NON_DETAILS_PANE,
            details: detailsView,
            bottom: CLOSED_DISCUSSION_NON_DETAILS_PANE,
        } : null,
    }), [detailsView, pane]);
    const deviceType = useDeviceType();
    const surfaceScope = props.surfaceScope;
    const renderers = React.useMemo(() => [
        ...DISCUSSION_WORKFLOW_RENDERERS,
        ...createExecutionRunDetailsSurfaceRenderers({ owner: 'workspace', sessionId: null, serverId: props.serverId }),
        ...(surfaceScope ? [createPluginDetailsDestinationSurfaceRenderer({
            targetKind: 'app', projection: surfaceScope.pluginUiProjection,
            mount: {
                serverId: surfaceScope.serverId, machineId: surfaceScope.machineId, platform: surfaceScope.platform,
                formFactor: resolvePluginUiRuntimeFormFactor({ deviceType }),
                projectionPhase: surfaceScope.projectionPhase,
                projectionInteractionEnabled: surfaceScope.interactionEnabled,
            },
        })] : []),
    ], [deviceType, props.serverId, surfaceScope]);
    const callbacks = React.useMemo(() => createDetailsSurfacePaneCallbacks({
        openTab: pane.openDetailsTab, closeTab: pane.closeDetailsTab, replaceTab: pane.replaceDetailsTab,
        pinTab: pane.pinDetailsTab, unpinTab: pane.unpinDetailsTab,
    }), [pane.openDetailsTab, pane.closeDetailsTab, pane.replaceDetailsTab, pane.pinDetailsTab, pane.unpinDetailsTab]);
    // On a phone Details covers the whole page, its header too, so its own band names the Discussion Back leads to.
    // Beside the thread the pane's close is in reach, as a Session's is. A Start in its own sheet keeps the sheet's way out.
    const inStartSheet = React.useContext(PhoneDetailsStartContext) !== null;
    const phone = useSurfaceStateSize() === 'phone' && !inStartSheet;
    const address = React.useMemo(() => props.serverId ? { serverId: props.serverId } : null, [props.serverId]);
    const namedIds = React.useMemo(() => phone && props.discussionId ? [props.discussionId] : [], [phone, props.discussionId]);
    const title = useDiscussionTitles({ address, discussionIds: namedIds }).get(props.discussionId ?? '') ?? '';
    const [band] = React.useState(createPhoneDetailsBandStore);
    // The page under this cover is the Discussion: a Task's "From …" leads there by taking the cover away.
    const covers = phone && pane.scopeState?.isOpen === true;
    const { closeDetails } = pane;
    React.useEffect(() => covers && props.serverId && props.discussionId
        ? registerCoveredDiscussion({ serverId: props.serverId, discussionId: props.discussionId, uncover: closeDetails }) : undefined,
    [closeDetails, covers, props.discussionId, props.serverId]);
    const { theme } = useUnistyles();
    const renderClose = React.useCallback(() => <IconButton variant="plain" size={DETAILS_TAB_STRIP_METRICS.actionSizePx}
        testID="discussion-details-close" accessibilityLabel={t('session.detailsPanel.closeA11y')} onPress={pane.closeDetails}
        icon={<Icon name="x" size={DETAILS_TAB_STRIP_METRICS.actionGlyphPx} color={theme.colors.text.secondary} />} />,
    [pane.closeDetails, theme.colors.text.secondary]);
    return <View style={{ flex: 1, minHeight: 0, minWidth: 0 }}>
        {phone ? <PhoneDetailsBand store={band} testID="discussion-details-header" title={title} onBack={pane.closeDetails} backTestID="discussion-details-back" /> : null}
        <DetailsSplitWorkspace pane={detailsPaneApi} closeLastTab={pane.closeDetails}
            renderHeaderActions={phone || inStartSheet ? null : renderClose}
            renderTabContent={(tab, presentation) => {
                const content = <DetailsSurfaceHost paneScopeId={props.scopeId} tab={tab} active={presentation.active}
                    scope={DISCUSSION_DETAILS_SCOPE} region="details" renderers={renderers} callbacks={callbacks} />;
                return phone && isPluginDetailsDestinationResourceCandidate(tab.resource)
                    ? <PhoneDetailsTabPage store={band} tabKey={tab.key} active={presentation.active}>{content}</PhoneDetailsTabPage> : content;
            }} />
    </View>;
}

const selectDiscussionRightPaneState = (scope: Readonly<{ right: Readonly<{ isOpen: boolean; activeTabId: string | null; selectedDestination?: unknown }> }> | null) =>
    scope ? {
        isOpen: scope.right.isOpen,
        activeTabId: scope.right.activeTabId,
        selectedDestination: scope.right.selectedDestination ?? null,
    } : null;

const selectDiscussionRightOpenAndTab = (scope: Readonly<{ right: Readonly<{ isOpen: boolean; activeTabId: string | null }> }> | null) =>
    scope ? { isOpen: scope.right.isOpen, activeTabId: scope.right.activeTabId } : null;

const selectDetailsOpen = (scope: Readonly<{ details: Readonly<{ isOpen: boolean }> }> | null) => scope?.details.isOpen === true;
const selectNoDetailsCover = () => false;

function useDiscussionRightSidebarSelection(scopeId: string) {
    const pane = useAppPaneScope(scopeId, selectDiscussionRightPaneState);
    const navigation = React.useContext(DiscussionNavigationContext)!;
    const tabs = React.useMemo(() => navigation.items.filter(item => item.navigation.kind !== 'page'), [navigation.items]);
    const selection = resolveRightSidebarTabSelection<DiscussionRightSidebarTabId>({
        activeTabId: pane.scopeState?.activeTabId,
        selectedDestination: (pane.scopeState?.selectedDestination ?? null) as Parameters<typeof resolveRightSidebarTabSelection>[0]['selectedDestination'],
        tabs,
        projectionPhase: 'current',
        scope: 'discussion',
    });
    return { pane, tabs, activeTabId: selection.kind === 'available' ? selection.tab.id : null };
}

/** The Discussion's side pane: the open tab's header and its panel, in the pane every page uses. */
function DiscussionRightSidebar(props: Readonly<{ scopeId: string; store: DiscussionRightSidebarPanelsStore }>): React.ReactElement {
    const panels = React.useSyncExternalStore(props.store.subscribe, props.store.read, props.store.read);
    const { pane, tabs, activeTabId } = useDiscussionRightSidebarSelection(props.scopeId);
    // The open tab tells the band what it shows (Details › Storage) through the pane header slot, as a Session's tabs do.
    return (
        <PaneHeaderSlotProvider>
        <View testID="discussion-right-sidebar" style={{ flex: 1, minHeight: 0 }}>
            <RightSidebarPaneHeader testID="discussion-right-sidebar.header" tabs={tabs} activeTabId={activeTabId} onClose={pane.closeRight} />
            <SurfaceStateSizeProvider size="pane"><SidePaneBodyProvider>
                <View style={{ flex: 1, minHeight: 0 }}>{activeTabId && panels
                    ? <PaneHeaderSlotScope slotKey={activeTabId}>{panels[activeTabId]}</PaneHeaderSlotScope> : null}</View>
            </SidePaneBodyProvider></SurfaceStateSizeProvider>
        </View>
        </PaneHeaderSlotProvider>
    );
}

/** The Discussion's action rail: the same rail and toggle owner a Session's or the App's uses. */
function DiscussionRightSidebarActionRail(props: Readonly<{ scopeId: string }>): React.ReactElement {
    const { pane, tabs, activeTabId } = useDiscussionRightSidebarSelection(props.scopeId);
    const rightPaneHiddenByDetails = usePaneActionRailRightPaneHiddenByDetails();
    const navigation = React.useContext(DiscussionNavigationContext)!;
    const execute = useMountedScopeActionCommand(navigation.scope);
    const side = navigation.readColumn('side');
    const main = navigation.readColumn('main');
    usePublishRightSidebarActions({ tabs: side.tabs ?? [], activeTab: side.activeTab, selectTab: side.selectTab!, items: side.items,
        main: { tabs: main.tabs ?? [], activeTab: main.activeTab, selectTab: main.selectTab!, items: main.items } });
    return <RightSidebarActionRail surfaceId={DISCUSSION_DESKTOP_NAVIGATION_ADDRESS} testID="discussion-right-sidebar-action-rail" testIDPrefix="discussion-right-sidebar-rail"
        onOpenCustomizer={() => {
            const customizer = resolveDiscussionNavigationCustomizer({ items: navigation.items, device: 'desktop' });
            fireAndForget(import('@/components/ui/navigation/NavigationPlacementCustomizer').then(({ DetailNavigationCustomizer }) => {
                Modal.show({ component: DetailNavigationCustomizer, props: customizer });
            }), { tag: 'DiscussionNavigation.customize' });
        }}
        actions={tabs.map((tab) => ({
            id: tab.id,
            label: getRightSidebarTabLabel(tab),
            shortcutCommandId: sessionPanelKeyboardCommands.find(command => command.tabId === tab.id)?.id,
            icon: tab.icon,
            defaultPlacement: tab.defaultPlacement,
            allowedPlacements: tab.allowedPlacements,
            ...(tab.owner === 'builtin' ? { group: tab.railGroup } : {}),
            active: pane.scopeState?.isOpen === true && !rightPaneHiddenByDetails && activeTabId === tab.id,
            disabled: false,
            onPress: () => toggleRightSidebarTab({
                closeRight: () => selectDiscussionNavigationItem(execute, navigation, tab.id, false),
                closeDetails: pane.closeDetails,
                scopeState: pane.scopeState ? { right: { isOpen: pane.scopeState.isOpen } } : null,
            }, tab.id, activeTabId, id => selectDiscussionNavigationItem(execute, navigation, id), rightPaneHiddenByDetails),
        }))} />;
}

/**
 * One responsive Discussion host. It keeps the thread mounted while desktop pane chrome and phone
 * surfaces change around it; the pane may be drawn outside this subtree, so its adapters carry the
 * panel store themselves.
 */
export function DiscussionPaneHost(props: Readonly<{
    main: React.ReactNode;
    discussionId?: string;
    /** The draft shown while the Discussion doesn't exist yet. */
    draftId?: string | null;
    scope?: ServerAccountScope | null;
    onSurfaceChange?: (surface: DiscussionMobileSurface) => void;
    /** Narrow routes keep this host mounted but do not expose desktop pane destinations. */
    paneEnabled?: boolean;
    /** A cockpit phone can replace the thread with one of the pane-backed surfaces without remounting it. */
    phoneSurface?: DiscussionMobileSurface | null;
    onBackToThread?: () => void;
}>): React.ReactElement {
    const [store] = React.useState(createDiscussionRightSidebarPanelsStore);
    const scopeId = useDestinationPaneScopeId(buildDiscussionPaneScopeId(props));
    const pane = useAppPaneScope(scopeId, selectDiscussionRightOpenAndTab);
    const items = useDetailNavigationItems({ scope: 'discussion' });
    const surface = props.phoneSurface ?? 'chat';
    const phone = props.phoneSurface != null;
    const detailsCoverPage = useAppPaneScope(scopeId, phone ? selectDetailsOpen : selectNoDetailsCover).scopeState === true;
    const select = React.useCallback((item: DetailNavigationItem) => {
        if (phone) {
            const next = discussionSurfaceForItem(item);
            if (!next) return;
            pane.closeDetails();
            props.onSurfaceChange?.(next);
        } else if (item.navigation.kind === 'companion') pane.openRight({ tabId: item.navigation.companion });
    }, [phone, props.onSurfaceChange, pane.closeDetails, pane.openRight]);
    const navigation = useDiscussionNavigation({ discussionId: props.discussionId ?? '', scope: props.scope ?? null,
        phone, items, surface, detailsCoverPage,
        sideVisible: pane.scopeState?.isOpen === true, activeCompanionId: pane.scopeState?.activeTabId ?? undefined,
        onSelect: select, setVisible: (column, visible) => {
            if (phone) { if ((!visible && column === 'side') || (visible && column === 'main')) props.onSurfaceChange?.('chat'); }
            else if (column === 'side') { if (visible) pane.openRight(); else pane.closeRight(); }
        },
    });
    const execute = useMountedScopeActionCommand(navigation.scope);
    const selectKeyboardTab = React.useCallback((id: string) => selectDiscussionNavigationItem(execute, navigation, id), [execute, navigation]);
    const panelsEnabled = phone || props.paneEnabled !== false;
    useRightSidebarKeyboardCommands(navigation.items, selectKeyboardTab, panelsEnabled);
    const projection = useAppShellPluginUiProjection(view => props.discussionId && props.scope
        && areServerAccountScopesEqual(view.accountLifetime?.scope, props.scope) ? {
            pluginUiProjection: view.pluginUiProjection, accountLifetime: view.accountLifetime,
            projectionPhase: view.phase, machineId: view.machineId, platform: view.platform,
            interactionEnabled: view.interactionEnabled,
        } : null, Boolean(props.discussionId && props.scope));
    const serverId = props.scope?.serverId;
    const surfaceScope = React.useMemo(() => projection ? {
        targetKind: 'app' as const, serverId, ...projection,
    } : undefined, [projection, serverId]);
    const adapters = React.useMemo(() => {
        const render = ({ scopeId }: Readonly<{ scopeId: string }>) => <DiscussionNavigationContext.Provider value={navigation}>
            <DiscussionRightSidebar scopeId={scopeId} store={store} /></DiscussionNavigationContext.Provider>;
        const sidebar: PaneRightSidebarAdapter = {
            available: true,
            render,
            renderActionRail: ({ scopeId }) => <DiscussionNavigationContext.Provider value={navigation}>
                <DiscussionRightSidebarActionRail scopeId={scopeId} /></DiscussionNavigationContext.Provider>,
        };
        const pane: PaneBuiltinAdapter = {
            destinationIds: items.filter(item => item.navigation.kind === 'companion').map(item => item.id),
            defaultDestinationId: 'discussionParticipants',
            render,
        };
        const details: PaneBuiltinAdapter = {
            destinationIds: ['details'], defaultDestinationId: 'details',
            render: ({ scopeId }) => <DiscussionDetailsPane scopeId={scopeId} serverId={serverId}
                discussionId={props.discussionId} surfaceScope={surfaceScope} />,
        };
        return { sidebar, pane, details };
    }, [store, navigation, items, serverId, props.discussionId, surfaceScope]);
    return (
        <DiscussionRightSidebarPanelsContext.Provider value={panelsEnabled ? store : null}>
            <DiscussionNavigationContext.Provider value={navigation}>
            <DiscussionPhoneSurfacePresentation items={items} store={store} surface={surface} onBackToThread={props.onBackToThread}
                main={<AppPaneScopeHost
                    scopeId={scopeId}
                    surfaceScope={surfaceScope}
                    detailsPaneBuiltinAdapter={adapters.details}
                    {...(props.paneEnabled === false ? {} : {
                        rightSidebarAdapter: adapters.sidebar,
                        rightPaneBuiltinAdapter: adapters.pane,
                    })}
                    main={props.main}
                />} />
            </DiscussionNavigationContext.Provider>
        </DiscussionRightSidebarPanelsContext.Provider>
    );
}

function DiscussionPhoneSurfacePresentation(props: Readonly<{
    items: readonly DetailNavigationItem[];
    store: DiscussionRightSidebarPanelsStore;
    surface: DiscussionMobileSurface;
    onBackToThread?: () => void;
    main: React.ReactNode;
}>): React.ReactElement {
    const entry = props.surface === 'chat'
        ? null
        : resolveDiscussionMobileSurfaces(props.items).find((candidate) => candidate.surface === props.surface) ?? null;
    const presented = useLayoutPresentationActive();
    return <>
        <View style={[{ flex: 1, minHeight: 0 }, entry ? { display: 'none' } : null]}>
            <PluginSurfaceFocusEligibilityProvider active={entry === null}>
                <DiscussionPhoneDetailsPresentedContext.Provider value={presented && entry?.tabId === 'discussionDetails'}>
                    {props.main}
                </DiscussionPhoneDetailsPresentedContext.Provider>
            </PluginSurfaceFocusEligibilityProvider>
        </View>
        {entry ? <DiscussionPhonePanelSurface store={props.store} entry={entry} onBackToThread={props.onBackToThread} /> : null}
    </>;
}

function DiscussionPhonePanelSurface(props: Readonly<{
    store: DiscussionRightSidebarPanelsStore;
    entry: ReturnType<typeof resolveDiscussionMobileSurfaces>[number];
    onBackToThread?: () => void;
}>): React.ReactElement {
    // The surface's own foot (Leave, a pinned row) clears the phone's floating bar, as a Session page's does.
    const barClearance = useFloatingChromeClearance();
    return <View testID={`discussion-phone-surface-${props.entry.surface}`} style={{ flex: 1, minHeight: 0, paddingBottom: barClearance }}>
        <RightSidebarPaneHeader testID="discussion-phone-surface.header" tabs={[props.entry.tab]} activeTabId={props.entry.tab.id} onBack={props.onBackToThread} />
        <DiscussionPhonePageStrip />
        <SurfaceStateSizeProvider size="phone"><SidePaneBodyProvider>
            <DiscussionPhonePanel store={props.store} tabId={props.entry.tabId} />
        </SidePaneBodyProvider></SurfaceStateSizeProvider>
    </View>;
}

function DiscussionPhonePanel(props: Readonly<{
    store: DiscussionRightSidebarPanelsStore;
    tabId: DiscussionRightSidebarTabId;
}>): React.ReactElement | null {
    const panels = React.useSyncExternalStore(props.store.subscribe, props.store.read, props.store.read);
    return panels ? <View style={{ flex: 1, minHeight: 0 }}>{panels[props.tabId]}</View> : null;
}

/**
 * A phone's Discussion: the same panels the rail shows, presented as the surfaces its phone bar switches
 * between (as a Session's phone surfaces are). The thread stays mounted under a surface, so its draft,
 * scroll and the panels it publishes carry over; Back on a surface returns to the thread.
 */
export function DiscussionPhoneSurfaceHost(props: Readonly<{
    surface: DiscussionMobileSurface;
    onBackToThread: () => void;
    main: React.ReactNode;
}>): React.ReactElement {
    const [store] = React.useState(createDiscussionRightSidebarPanelsStore);
    const items = useDetailNavigationItems({ scope: 'discussion' });
    return (
        <DiscussionRightSidebarPanelsContext.Provider value={store}>
            <DiscussionPhoneSurfacePresentation items={items} store={store} surface={props.surface} onBackToThread={props.onBackToThread} main={props.main} />
        </DiscussionRightSidebarPanelsContext.Provider>
    );
}
