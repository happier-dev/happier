import * as React from 'react';
import { useRouter } from 'expo-router';
import { useCurrentRoutePathnameSelector } from '@/components/appShell/workspace/currentRouteLocation';
import type { PluginUiDestinationReferenceV1, PluginUiInstanceKeyV1 } from '@happier-dev/protocol/plugins/ui';

import { useOptionalAppPaneContext } from '@/components/appShell/panes/AppPaneProvider';
import type { AppPaneContextValue } from '@/components/appShell/panes/AppPaneContext';
import { useDetailsPaneAvailable } from '@/components/appShell/panes/details/detailsPaneAvailability';
import type { SelectedPaneDestinationV1 } from '@/components/appShell/panes/model/selectedPaneDestination';
import { selectedPaneDestinationTabKey } from '@/components/appShell/panes/model/selectedPaneDestination';
import { useOpenPaneDestinationWindow } from '@/components/appShell/panes/useOpenPaneDestinationWindow';
import { qualifyPaneScopeId } from '@/components/appShell/panes/paneScopeIdentity';
import {
    useWorkspaceFocusedPathnameSelector,
    useWorkspaceRouterFacts,
} from '@/components/appShell/workspace/WorkspaceNavigationContext';
import type { PluginSurfaceOpenOutcome } from '@/components/plugins/surfaces/openPluginSurface';
import {
    stagePluginSurfacePaneLaunch,
    usePluginSurfacePaneLaunchScope,
    type PluginSurfaceDestinationContainerHandler,
    type PluginSurfacePaneLaunchStore,
} from '@/components/plugins/surfaces/pluginSurfaceDestinationNavigation';
import {
    buildPluginPanelsRoute,
    PLUGIN_PANELS_ROUTE,
} from '@/components/settings/plugins/model/pluginsSurfaceRoutes';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';
import { fireAndForget } from '@/utils/system/fireAndForget';

/**
 * The one AppPane scope of the App's own pages (Plugins, plugin pages): their right sidebar lists the
 * App panels. Pane state lives in the app-lifetime `AppPaneProvider` reducer, so a panel can be
 * selected here before the page that shows it is entered.
 */
export const APP_PANE_SCOPE_ID = 'app';

export type OpenAppRightSidebarTabInput = Readonly<{
    destination: PluginUiDestinationReferenceV1;
    /** A multiple-instance panel's bounded instance key, when its opener supplied one. */
    instanceKey?: PluginUiInstanceKeyV1;
    /** The pane scope of the page on screen, or `null` when that page has no right sidebar. */
    activeScopeId: string | null;
    /** Side panes stand beside the page here (not a phone, panes not turned off). */
    sidePanesAvailable: boolean;
    pathname: string;
    select: (scopeId: string, destination: SelectedPaneDestinationV1) => void;
    navigate: (href: string) => void;
    /** The canonical workspace admits/reuses the page before revealing its instance scope. */
    openAppPage?: (href: string, onOpened: (scopeId: string) => void) => void;
}>;

/**
 * Where an App panel (`rightSidebarTab × app`) opens: in the right sidebar of the page on screen —
 * a Session's, a Project's or the App's, which all list App panels — without navigating. On a phone,
 * or on a page with no right sidebar, it is its own page under Plugins.
 */
export function openAppRightSidebarTab(input: OpenAppRightSidebarTabInput): void {
    const selected: SelectedPaneDestinationV1 = {
        kind: 'plugin',
        destination: input.destination,
        ...(input.instanceKey === undefined ? {} : { instanceKey: input.instanceKey }),
    };
    if (input.sidePanesAvailable && input.activeScopeId !== null) {
        input.select(input.activeScopeId, selected);
        return;
    }
    if (input.openAppPage) {
        input.openAppPage(buildPluginPanelsRoute(input.destination), scopeId => input.select(scopeId, selected));
        return;
    }
    input.select(APP_PANE_SCOPE_ID, selected);
    if (input.pathname.replace(/\/+$/, '') !== PLUGIN_PANELS_ROUTE) {
        input.navigate(buildPluginPanelsRoute(input.destination));
    }
}

function useOpenAppPanelPage(facts: ReturnType<typeof useWorkspaceRouterFacts>): OpenAppRightSidebarTabInput['openAppPage'] {
    const dispatch = useOptionalAppPaneContext(value => value.dispatch);
    return React.useMemo(() => facts?.active && !facts.hasPhone ? (href: string, onOpened: (scopeId: string) => void) => {
        facts.read()?.openHref(href, { reuseExisting: true, onOpened: () => {
            const destination = facts.read()?.findOpenHref?.(href);
            if (destination) {
                const scopeId = qualifyPaneScopeId(APP_PANE_SCOPE_ID, destination.tabId);
                dispatch?.({ type: 'activateScope', scopeId });
                onOpened(scopeId);
            }
        } });
    } : undefined, [dispatch, facts]);
}

function isPluginPanelsRoute(pathname: string): boolean {
    return pathname.replace(/\/+$/, '') === PLUGIN_PANELS_ROUTE;
}

const SELECT_WORKSPACE_PLUGIN_PANELS_ROUTE = (pathname: string | null): boolean =>
    pathname !== null && isPluginPanelsRoute(pathname);

function useOnPluginPanelsRoute(workspace: ReturnType<typeof useWorkspaceRouterFacts>): boolean {
    // The workspace provider always supplies its route and stays mounted for this consumer's lifetime.
    // eslint-disable-next-line react-hooks/rules-of-hooks -- route ownership is fixed by the mounted provider.
    if (workspace) return useWorkspaceFocusedPathnameSelector(SELECT_WORKSPACE_PLUGIN_PANELS_ROUTE);
    // eslint-disable-next-line react-hooks/rules-of-hooks -- unhosted consumers follow the current route owner.
    return useCurrentRoutePathnameSelector(isPluginPanelsRoute);
}

const selectAppPaneNavigationActions = (value: AppPaneContextValue) => ({
    dispatch: value.dispatch,
    getReadState: value.getReadState,
    getDriver: value.getDriver,
});

function readAppSidebarScopeId(activeScopeId: string | null, getDriver: AppPaneContextValue['getDriver']): string | null {
    return activeScopeId && getDriver(activeScopeId)?.rightSidebarAdapter?.supportsAppTabs === true
        ? activeScopeId
        : null;
}

/** The live bindings of {@link openAppRightSidebarTab}: pane state, the device and the router. */
export function useOpenAppRightSidebarTab(): (destination: PluginUiDestinationReferenceV1) => void {
    const router = useRouter();
    const workspaceFacts = useWorkspaceRouterFacts();
    const onPluginPanelsRoute = useOnPluginPanelsRoute(workspaceFacts);
    const pane = useOptionalAppPaneContext(selectAppPaneNavigationActions);
    const openWindow = useOpenPaneDestinationWindow();
    const openAppPage = useOpenAppPanelPage(workspaceFacts);
    const sidePanesAvailable = useDetailsPaneAvailable();
    // Read active scope at press time and subscribe only to the plugin-panels boolean so
    // ordinary route navigations and pane-scope switches never re-render shell callers.
    const latest = React.useRef({ router, onPluginPanelsRoute, pane, sidePanesAvailable, openAppPage });
    latest.current = { router, onPluginPanelsRoute, pane, sidePanesAvailable, openAppPage };
    return React.useCallback((destination) => {
        const facts = latest.current;
        if (!facts.pane) return;
        const { dispatch, getReadState, getDriver } = facts.pane;
        const readState = getReadState();
        const scopeId = readAppSidebarScopeId(readState.activeScopeId, getDriver);
        if (scopeId && readState.scopes[scopeId]?.right.presentation) {
            fireAndForget(openWindow(scopeId, selectedPaneDestinationTabKey('right'), () => {
                dispatch({ type: 'selectRightDestination', scopeId, destination: { kind: 'plugin', destination } });
            }), { tag: 'openAppRightSidebarTab' });
            return;
        }
        openAppRightSidebarTab({
            destination,
            activeScopeId: scopeId,
            sidePanesAvailable: facts.sidePanesAvailable,
            pathname: facts.onPluginPanelsRoute ? PLUGIN_PANELS_ROUTE : '',
            openAppPage: facts.openAppPage,
            select: (scopeId, selected) => dispatch({ type: 'selectRightDestination', scopeId, destination: selected }),
            navigate: (href) => {
                const result = runGuardedNavigation(() => facts.router.push(href as never));
                if (result !== true) fireAndForget(result, { tag: 'openAppRightSidebarTab' });
            },
        });
    }, [openWindow]);
}

/**
 * The app-target `rightSidebarTab` navigation owner (a plugin's `openSurface` to an App panel). It is
 * registered at app lifetime with the app-target binding, so a plugin's first open works before any
 * particular page is mounted. It stages the admitted launch input into the shared pane handoff scope,
 * then opens the panel where {@link openAppRightSidebarTab} says.
 */
export function createAppScopeRightSidebarDestinationHandler(input: Readonly<{
    /** The app-lifetime pane handoff scope; absent means no bounded carrier. */
    store: PluginSurfacePaneLaunchStore | null;
    /** Opens the panel; absent outside an AppPane host. */
    open: ((destination: PluginUiDestinationReferenceV1, instanceKey?: PluginUiInstanceKeyV1) => void | PluginSurfaceOpenOutcome | Promise<PluginSurfaceOpenOutcome>) | null;
}>): PluginSurfaceDestinationContainerHandler {
    return (resolution) => {
        if (resolution.placement.binding.container !== 'rightSidebarTab' || !input.open) {
            return {
                ok: false,
                code: 'unavailable',
                reason: 'plugin_surface_open_destination_owner_unavailable',
            };
        }
        // Selection is durable pane state while launch input is not. Refuse the open rather than
        // selecting a destination that would then render without the argument its caller supplied.
        if (!input.store || !stagePluginSurfacePaneLaunch({ store: input.store, resolution })) {
            return {
                ok: false,
                code: 'unavailable',
                reason: 'plugin_surface_open_origin_unavailable',
            };
        }
        return input.open(resolution.placement.binding.destination, resolution.request.instanceKey) ?? { ok: true };
    };
}

/** The sole React adapter binding that owner to the live pane state, device and router. */
export function useAppScopeRightSidebarDestinationHandler(window = false): PluginSurfaceDestinationContainerHandler {
    const router = useRouter();
    const workspaceFacts = useWorkspaceRouterFacts();
    const onPluginPanelsRoute = useOnPluginPanelsRoute(workspaceFacts);
    const paneContext = useOptionalAppPaneContext(selectAppPaneNavigationActions);
    const openWindow = useOpenPaneDestinationWindow();
    const openAppPage = useOpenAppPanelPage(workspaceFacts);
    const sidePanesAvailable = useDetailsPaneAvailable();
    const store = usePluginSurfacePaneLaunchScope()?.store ?? null;
    const dispatch = paneContext?.dispatch ?? null;
    const getReadState = paneContext?.getReadState ?? null;
    const getDriver = paneContext?.getDriver ?? null;
    const open = React.useMemo(() => (dispatch && getReadState && getDriver
        ? (destination: PluginUiDestinationReferenceV1, instanceKey?: PluginUiInstanceKeyV1) => {
            const readState = getReadState();
            if (window && readState.activeScopeId === null) {
                return { ok: false as const, code: 'unavailable' as const, reason: 'desktop_window_pane_owner_unavailable' };
            }
            const scopeId = readAppSidebarScopeId(readState.activeScopeId, getDriver);
            if (scopeId && (window || readState.scopes[scopeId]?.right.presentation)) {
                return openWindow(scopeId, selectedPaneDestinationTabKey('right'), () => dispatch({
                    type: 'selectRightDestination', scopeId, destination: { kind: 'plugin', destination,
                        ...(instanceKey === undefined ? {} : { instanceKey }) },
                }));
            }
            return openAppRightSidebarTab({
                destination,
                ...(instanceKey === undefined ? {} : { instanceKey }),
                activeScopeId: scopeId,
                sidePanesAvailable,
                pathname: onPluginPanelsRoute ? PLUGIN_PANELS_ROUTE : '',
                openAppPage,
                select: (scopeId, selected) => dispatch({ type: 'selectRightDestination', scopeId, destination: selected }),
                navigate: (href) => { router.push(href as Parameters<typeof router.push>[0]); },
            });
        }
        : null
    ), [dispatch, getDriver, getReadState, onPluginPanelsRoute, openAppPage, openWindow, router, sidePanesAvailable, window]);
    return React.useMemo(() => createAppScopeRightSidebarDestinationHandler({ store, open }), [open, store]);
}
