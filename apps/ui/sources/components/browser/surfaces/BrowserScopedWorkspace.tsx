import * as React from 'react';

import { useAppPaneScope, type AppPaneScopeApi } from '@/components/appShell/panes/hooks/useAppPaneScope';
import type { PaneScopeState } from '@/components/appShell/panes/model/appPaneReducer';
import { buildDetailsWorkspaceStateView } from '@/components/appShell/panes/details/workspace/detailsWorkspaceSelectors';
import { DetailsSplitWorkspace } from '@/components/appShell/panes/details/workspace/DetailsSplitWorkspace';
import type { DetailsTab, DetailsTabState } from '@/components/appShell/panes/details/workspace/detailsWorkspaceTypes';
import {
    DetailsSurfaceHost,
    createDetailsSurfacePaneCallbacks,
    type DetailsSurfaceScopeV1,
} from '@/components/appShell/panes/details/surfaces';
import type { BrowserPlatformV1 } from '@happier-dev/protocol/browser/view/v1';
import type { BrowserLaunchpadRow } from '@/sync/domains/browser/targets';
import type { LocalServicePreviewState } from '@/sync/domains/local/services/preview/store';
import type { PluginUiProjectionCurrentness } from '@/sync/domains/plugins/ui/usePluginUiProjectionCurrentness';
import { t } from '@/text';

import { createBrowserViewDetailsSurfaceRenderer } from './browserDetailsSurfaceRenderer';
import type { BrowserSurfaceProductModels } from './BrowserSurfaceHost';
import {
    BROWSER_LAUNCHPAD_DETAILS_TAB_KEY,
    createBrowserLaunchpadDetailsTab,
    readBrowserViewDetailsResource,
    resolveBrowserTabPresentation,
    selectBrowserWorkspaceViewerTab,
} from './browserSurfaceDetailsTabModel';
import type { OpenBrowserTargetScope } from './openBrowserTargetInWorkspace';
import { useOpenBrowserTargetInWorkspace } from './useOpenBrowserTargetInWorkspace';
import { useSessionViewerSourceAccountLifetime } from '@/components/sessions/viewer/SessionViewerSourceAccountScope';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { useRetainedPresentationSlotVisible } from '@/components/ui/presentation/retainedPresentationSlots';

/**
 * Mobile browser surface, mounted on BOTH the session cockpit and the project cockpit. It hosts the
 * SAME details-workspace tab engine as desktop (D2-revised): `browser-view` tabs reorder/close/
 * activate identically through the canonical reducer/strip/chrome. The launchpad is the new-tab
 * page (rendered as the empty-group state and reachable via the strip's `+`). Splits are off by
 * default (single-group mobile); opening a target lands a `browser-view` tab in the focused group.
 */
const EMPTY_BROWSER_PANE_TAB_STATE: Readonly<Record<string, unknown>> = Object.freeze({});
const CLOSED_NON_DETAILS_PANE_STATE = Object.freeze({
    isOpen: false,
    activeTabId: null,
    selectedDestination: null,
    tabState: EMPTY_BROWSER_PANE_TAB_STATE,
});
const selectBrowserWorkspaceDetailsState = (scope: PaneScopeState | null) => scope?.details ?? null;

export function BrowserScopedWorkspace(props: Readonly<{
    scopeId: string;
    destinationTab?: DetailsTab | null;
    scope: DetailsSurfaceScopeV1;
    openScope: OpenBrowserTargetScope;
    platform: BrowserPlatformV1;
    presentation?: 'workspace' | 'viewer';
    visible?: boolean;
    presentationSlotId?: string;
    keepAliveAboveRouter?: boolean;
    localServicePreviewState?: LocalServicePreviewState | null;
    localServicePreviewServerId?: string | null;
    /**
     * Workspace-ranked launchpad rows for the mobile new-tab/launchpad page. Threaded from the
     * mounting surface (which assembles the live feed via `useBrowserSurfaceHostProps`) so the
     * mobile launchpad shows running services + recents, not just URL entry.
     */
    launchpadRows?: readonly BrowserLaunchpadRow[];
    localServiceTargets?: readonly import('@/sync/domains/local/services/launch').LocalServiceLaunchTarget[];
    launchpadRefreshStatus?: 'idle' | 'refreshing' | 'error';
    launchpadRefreshError?: string | null;
    onRefreshLaunchpad?: () => void;
    productModels?: BrowserSurfaceProductModels | null;
    /**
     * The exact already-admitted plugin projection for this Browser surface.
     * Browser target identity is presentation context only; plugin effects use
     * this projection's currentness and execution facts.
     */
    pluginProjection?: PluginUiProjectionCurrentness;
    /** Session-only action context; project Browser surfaces deliberately pass `null`. */
    pluginBrowserActionSessionId?: string | null;
    /**
     * A phone page (lab Qp): there is no tab strip, the page is the pane, and New tab, pin, Close tab
     * and the other pages live in the page's ⋯ (the Details group lends them; one tab bar on a phone).
     */
    collapseSingleTab?: boolean;
    /**
     * A phone page: closing its last tab leaves the Browser for where the person came from, as a phone Details pane
     * does (`DetailsTabGroupPanel` `closeLastTab`); the retained page then waits for the next open.
     */
    closeLastTab?: (() => void) | null;
    /** The surface's pane header, told whether a page (not the launchpad) is what the pane shows. */
    renderPaneHeader?: (state: Readonly<{ pageOpen: boolean }>) => React.ReactNode;
    testID?: string;
}>): React.ReactElement {
    const pane = useAppPaneScope(props.scopeId, selectBrowserWorkspaceDetailsState);
    const { destinationTab } = props;
    const { openDetailsTab } = pane;
    React.useEffect(() => {
        if (destinationTab) openDetailsTab(destinationTab, { present: false });
    }, [destinationTab, openDetailsTab]);
    const retainedSlotVisible = useRetainedPresentationSlotVisible();
    const visible = props.visible !== false && retainedSlotVisible;
    const sourceServerId = props.presentation === 'viewer' && props.scope.kind === 'session'
        ? props.scope.serverId ?? null
        : props.pluginProjection?.serverId ?? null;

    const viewerAccountLifetime = useSessionViewerSourceAccountLifetime();
    const details = React.useMemo(
        () => (pane.scopeState ? buildDetailsWorkspaceStateView(pane.scopeState) : null),
        [pane.scopeState],
    );
    const selectedTab = selectBrowserWorkspaceViewerTab(details);
    const pageOpen = Boolean(selectedTab && readBrowserViewDetailsResource(selectedTab.resource));
    // A phone page (lab Qp): the Details group owns its tabs as everywhere else, and on a phone it folds its strip
    // into the Browser's one `⋯` (pin or unpin, close, the other pages). Only the empty group, which has no tab to
    // pin or close, draws the launchpad bare.
    const phonePage = props.collapseSingleTab === true && props.presentation !== 'viewer';
    const emptyPhonePage = phonePage && (details?.tabs.length ?? 0) === 0;
    // The launchpad IS the new-tab page: render it as the empty-group state, and the strip `+`
    // (or, without a strip, the page's ⋯) re-opens it as a pinned tab so choosing a row routes
    // through the canonical opener.
    const openLaunchpad = React.useCallback(() => {
        pane.openDetailsTab(createBrowserLaunchpadDetailsTab(), { intent: 'pinned' });
    }, [pane.openDetailsTab]);
    const onOpenNewTab = phonePage && pageOpen ? openLaunchpad : undefined;

    const openBrowserViewTarget = useOpenBrowserTargetInWorkspace({
        scopeId: props.scopeId,
        accountLifetime: props.pluginProjection?.accountLifetime ?? viewerAccountLifetime,
        openDetailsTab: pane.openDetailsTab,
        scope: props.openScope,
        platform: props.platform,
        browserProfile: props.productModels?.browserProfile?.profile,
        localServiceTargets: props.localServiceTargets,
        launchpadRows: props.launchpadRows,
        localServiceAddressScope: props.scope.kind !== 'global' && props.scope.machineId ? {
            machineId: props.scope.machineId,
            ...(props.scope.kind === 'session' ? { sessionId: props.scope.sessionId } : {}),
            ...(props.scope.rootPath ? { scope: 'workspace', workspaceRoot: props.scope.rootPath } : {}),
        } : undefined,
    });

    const renderers = React.useMemo(() => [
        createBrowserViewDetailsSurfaceRenderer({
            platform: props.platform,
            visible,
            presentationSlotId: props.presentationSlotId,
            keepAliveAboveRouter: props.keepAliveAboveRouter,
            localServicePreviewState: props.localServicePreviewState,
            localServicePreviewServerId: props.localServicePreviewServerId,
            machineId: props.pluginProjection?.machineId ?? null,
            serverId: sourceServerId,
            pluginUiProjection: props.pluginProjection?.pluginUiProjection,
            pluginAccountLifetime: props.pluginProjection?.accountLifetime,
            pluginUiInteractionEnabled: props.pluginProjection?.phase === 'current'
                && props.pluginProjection?.interactionEnabled === true,
            pluginBrowserProjection: props.pluginProjection?.pluginBrowserProjection,
            pluginBrowserActionSessionId: props.pluginBrowserActionSessionId,
            launchpadRows: props.launchpadRows,
            localServiceTargets: props.localServiceTargets,
            launchpadRefreshStatus: props.launchpadRefreshStatus,
            launchpadRefreshError: props.launchpadRefreshError,
            onRefreshLaunchpad: props.onRefreshLaunchpad,
            productModels: props.productModels ?? undefined,
            onOpenTarget: openBrowserViewTarget,
            onOpenNewTab,
        }),
    ], [
        onOpenNewTab,
        openBrowserViewTarget,
        props.launchpadRefreshError,
        props.onRefreshLaunchpad,
        props.launchpadRefreshStatus,
        props.launchpadRows,
        props.localServiceTargets,
        props.localServicePreviewServerId,
        props.localServicePreviewState,
        props.platform,
        visible,
        props.presentationSlotId,
        props.keepAliveAboveRouter,
        props.pluginBrowserActionSessionId,
        props.pluginProjection?.interactionEnabled,
        props.pluginProjection?.phase,
        props.pluginProjection?.machineId,
        props.pluginProjection?.pluginBrowserProjection,
        props.pluginProjection?.pluginUiProjection,
        props.pluginProjection?.accountLifetime,
        sourceServerId,
        props.productModels,
    ]);

    const callbacks = React.useMemo(() => createDetailsSurfacePaneCallbacks({
        openTab: pane.openDetailsTab,
        closeTab: pane.closeDetailsTab,
        focusTab: pane.setActiveDetailsTab,
        pinTab: pane.pinDetailsTab,
        unpinTab: pane.unpinDetailsTab,
        replaceTab: (tabKey, tab, options) => pane.replaceDetailsTab(tabKey, tab, {
            ...options,
            openIfMissing: tabKey === BROWSER_LAUNCHPAD_DETAILS_TAB_KEY,
        }),
    }), [
        pane.closeDetailsTab,
        pane.openDetailsTab,
        pane.pinDetailsTab,
        pane.replaceDetailsTab,
        pane.setActiveDetailsTab,
        pane.unpinDetailsTab,
    ]);

    const renderSurface = React.useCallback((tab: DetailsTabState, emptyState: boolean, active: boolean) => (
        <DetailsSurfaceHost paneScopeId={props.scopeId} emptyState={emptyState} active={active}
            tab={tab}
            scope={props.scope}
            region="details"
            renderers={renderers}
            callbacks={callbacks}
        />
    ), [callbacks, props.scope, props.scopeId, renderers]);
    const renderTabContent = React.useCallback<React.ComponentProps<typeof DetailsSplitWorkspace>['renderTabContent']>(
        (tab, presentation) => renderSurface(tab, false, presentation.active),
        [renderSurface],
    );

    const renderEmptyState = React.useCallback(() => renderSurface({
        ...createBrowserLaunchpadDetailsTab(),
        isPreview: false,
        isPinned: true,
    } as DetailsTabState, true, visible), [renderSurface, visible]);

    // The canonical icon-only button, not a bare `Pressable` with `hitSlop`. Q2 finding A3-C9:
    // react-native-web 0.21 never reads `hitSlop` on `Pressable`/`View` and the desktop app IS the
    // web bundle, so the declared target did not exist on two of three platforms (and was clipped to
    // the parent on Android). `IconButton` grows a real press frame with box model instead, and
    // brings the pressed/hover/focus-visible states this control had none of.
    // A launcher belongs to the strip (`renderStripActions`): when a phone folds the strip, New tab moves into the
    // page's ⋯ and the `+` leaves with it, so it is never lent as a pane control.
    const renderStripActions = React.useCallback(() => (
        <IconButton
            testID={`${props.testID ?? 'browser-scoped-workspace'}-new-tab`}
            iconName="plus"
            accessibilityLabel={t('browserShell.tabs.newTab')}
            tooltip={t('browserShell.tabs.newTab')}
            variant="plain"
            size={28}
            iconSize={16}
            onPress={openLaunchpad}
        />
    ), [openLaunchpad, props.testID]);

    const resolveTabIconName = React.useCallback((tab: DetailsTabState) => (
        // A page tab takes the strip's own per-kind globe; only the launchpad differs.
        tab.key === BROWSER_LAUNCHPAD_DETAILS_TAB_KEY ? 'home' : null
    ), []);

    // Favicon/spinner slot for `browser-view` tabs (launchpad keeps its home icon). The shared
    // strip renders the slot; with no live favicon signal it falls back to the globe icon.
    const resolveTabPresentation = React.useCallback(
        (tab: DetailsTabState) => resolveBrowserTabPresentation(tab),
        [],
    );

    // Single-group mobile: pass a pane variant without the split affordance so the workspace does
    // not surface split-drag (splits remain a desktop-only escalation).
    const singleGroupPane = React.useMemo<AppPaneScopeApi>(() => ({
        ...pane,
        scopeState: details ? {
            mainHidden: false,
            right: CLOSED_NON_DETAILS_PANE_STATE,
            details,
            bottom: CLOSED_NON_DETAILS_PANE_STATE,
        } : null,
        splitDetailsGroup: undefined,
    }), [details, pane]);

    const paneHeader = props.renderPaneHeader?.({ pageOpen }) ?? null;
    if (props.presentation === 'viewer' || emptyPhonePage) {
        return <>
            {paneHeader}
            {renderSurface(selectedTab ?? {
                ...createBrowserLaunchpadDetailsTab(),
                isPreview: false,
                isPinned: true,
            }, selectedTab === null, visible)}
        </>;
    }

    return <>
        {paneHeader}
        <DetailsSplitWorkspace
            pane={singleGroupPane}
            resolveTabIconName={resolveTabIconName}
            resolveTabPresentation={resolveTabPresentation}
            renderTabContent={renderTabContent}
            renderStripActions={renderStripActions}
            closeLastTab={phonePage ? props.closeLastTab ?? null : null}
            renderEmptyState={renderEmptyState}
            testIds={{ root: props.testID }}
        />
    </>;
}
