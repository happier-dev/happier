import * as React from 'react';
import { PHONE_HOME_ROUTE } from '@/components/navigation/shell/PhoneHomeLogoButton';
import { useLaunchCurtainHold, useLaunchDestinationBodyMounted } from '@/boot/launchCurtain';
import { Platform } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { useGlobalSearchParams, usePathname, useRouter, useSegments } from 'expo-router';
import { useNavigationContainerRef } from 'expo-router/build/hooks/useNavigationContainerRef';
import { PROJECT_FILE_BACK_TO_ROUTE_PARAM, readProjectFileRouteTarget } from '@/components/projects/detail/projectRouteState';
import { resolveHref } from 'expo-router/build/link/href';
import { matchWorkspaceDestinationRoute, workspaceRouteHref } from './workspaceRoutes';
import { sessionScreenSingular } from '@/components/navigation/root/sessionScreenSingular';
import { CurrentRouteLocationProvider, readCurrentRouteLocation } from './currentRouteLocation';
import { randomUUID } from '@/platform/randomUUID';
import { Modal } from '@/modal';
import { t } from '@/text';

import { isWorkspacePageOverlayRoute } from './workspacePageOverlayRoutes';
import { useActiveServerAccountScope, useSetting } from '@/sync/domains/state/storage';
import { getActiveUnsavedChangesGuard, mountedTabHoldsUnsavedWork, runGuardedNavigation, runGuardedTabNavigation, type NavigationDepartureIntent } from '@/utils/navigation/runGuardedNavigation';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { hrefForDestinationRef, isApprovalInstanceRef, isProjectDestinationKnownGone, readDestinationInstanceTitle, resolveCurrentAppDestination, resolveDestinationRefFromHref, type CompactAppDestination, type DestinationRef } from '../destinations/compactAppDestinationCatalog';
import { desktopSessionTargetForDestination, type AppWindowRecord } from '@/desktop/window/appWindowBoot';
import { registerDesktopAppWindowWorkspace, getDesktopAppWindowWorkspaceLayouts, getDesktopAppWindowTabPresentations,
    getDesktopAppWindows, getDesktopAppWindowPlacedTabs, getDesktopAppWindowTransfers, focusDesktopAppWindow,
    focusDesktopAppWindowTab, returnDesktopAppWindowTab, closeDesktopAppWindowTab, moveDesktopAppWindowTab, openDesktopAppWindow } from '@/desktop/window/appWindowRuntime';
import { isDesktopHost, useDesktopHostRoleAvailability } from '@/utils/platform/desktopHost';
import { loadSyncTuning } from '@/sync/runtime/syncTuning';

import { createWorkspaceNavigationAdapter, workspaceMoveTabOutcome, type WorkspaceMove, type WorkspacePageTransition, sameDestinationRef, workspaceRestoredSessionKey, type WorkspaceOpenOptions } from './workspaceNavigationAdapter';
import { setAdmittedWorkspaceEntryHref } from './workspaceBrowserHistory';
import { bindWorkspaceBrowserHistory, createWorkspaceBrowserTransport, installWorkspaceBrowserHistory } from './workspaceBrowserTransport';
import { dispatchBrowserBackToLayerStack, hasBrowserBackLayer } from '@/keyboard/escape';
import { stepWorkspaceNavigation, type WorkspaceNavigationEntry } from './workspaceNavigationHistory';
import { useWorkspaceDisplayLayout, useWorkspaceState } from './useWorkspaceState';
import { useWorkspaceTabSync } from './useWorkspaceTabSync';
import { useWorkspaceFocusedRoute, WorkspaceNavigationProvider, type WorkspaceNavigationContextValue, type WorkspacePhoneControls, type WorkspaceDestinationTitle } from './WorkspaceNavigationContext';
import type { DestinationNavigation } from './DestinationInstanceHost';
import type { SplitCanvasHostControls } from '../splitCanvas/components/SplitCanvasHost';
import { createWorkspaceActionAdapter, selectWorkspaceTabsToClose, workspaceActionFailure, type WorkspaceActionOutcome } from './workspaceActions';
import { executeWorkspaceUiAction, registerMountedWorkspaceAction } from './workspaceActionRuntime';
import { admitWorkspaceSingletonState, workspaceSingletonDestinationIds } from './workspaceDestinationPolicy';
import { createWorkspaceState, reduceWorkspaceState, selectWorkspaceClosableTabIds, selectWorkspaceTabsForGoneDestinations, selectWorkspaceVisibleGroup, type WorkspaceAction, type WorkspaceState } from './workspaceState';
import { readRegisteredStorageState, subscribeRegisteredStorageState } from '@/sync/domains/state/storageStateReaderBridge';
import { resolvePhoneWorkspaceTabHref } from './workspacePhoneProjection';
import { WorkspaceRouteHostingContext } from './WorkspaceRouteHostingContext';
import { useOptionalAppPaneFindSeedContext, useOptionalPaneDriverReader } from '../panes/AppPaneProvider';
import { AppPaneContext } from '../panes/AppPaneContext';
import { listPaneWindowTabs, paneScopeIdsForWorkspaceTabs, preparePaneTabWindowTransfer, resolvePaneTabWindowTarget,
    setPaneTabWindowPresentation, clearPaneTabWindowPresentations, activatePaneWindowTab,
    closePaneWindowTab, movePaneWindowTab } from '../panes/paneTabWindowTransfer';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerProfileIdentifiersEquivalent, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { createSessionPaneScopeId } from '@/components/sessions/panes/sessionPaneScopeId';
import { BROWSER_HISTORY_NAVIGATION_CHANGED } from '@/utils/navigation/browserHistoryNavigation';
import { usePluginSurfaceDestinationNavigationBinding } from '@/components/plugins/surfaces/pluginSurfaceDestinationNavigation';
import { WorkspaceWindowTitle } from './WorkspaceWindowTitle';
import { clearRouteAnchorSessionId, getSessionSurfaceVisibilityResetVersion, setRouteAnchorSessionId, subscribeSessionSurfaceVisibilityReset } from '@/sync/domains/session/sessionSurfaceVisibility';
import { createSessionRouteServerScope, listSessionRouteHomeServerIds } from '@/hooks/session/sessionRouteServerScope';

function readBrowserHref(): string | null {
    return Platform.OS === 'web' && typeof window !== 'undefined'
        ? `${window.location.pathname}${window.location.search}${window.location.hash}` : null;
}

function subscribeBrowserHref(changed: () => void): () => void {
    if (Platform.OS !== 'web' || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return () => {};
    const target = window;
    target.addEventListener(BROWSER_HISTORY_NAVIGATION_CHANGED, changed);
    target.addEventListener('popstate', changed);
    return () => {
        target.removeEventListener(BROWSER_HISTORY_NAVIGATION_CHANGED, changed);
        target.removeEventListener('popstate', changed);
    };
}

const readServerHref = () => null;
const subscribeNoBrowserHref = () => () => {};
const NO_DESTINATION_TITLES: Readonly<Record<string, WorkspaceDestinationTitle>> = Object.freeze({});

function runNavigation(navigate: () => void, intent?: 'history', keepsTab?: (tabId: string) => boolean): void {
    // The destination renders at transition priority: the press paints first, and an open's reads start
    // while the destination renders instead of after one synchronous commit of the whole view.
    const result = runGuardedNavigation(() => React.startTransition(navigate), intent, keepsTab);
    if (result !== true) fireAndForget(result, { tag: 'Workspace.navigation' });
}

/** Slice 2 owns the layout; this owner alone translates navigation intent to it and the URL. */
/** The Session view leaf (`/session/<id>`), not one of its pages. */
const isSessionViewRoute = (path: string) => matchWorkspaceDestinationRoute(path)?.routeKey === 'session/[id]';

/**
 * The path params of `path` when the workspace hosts it (any destination route pattern). While the workspace
 * hosts the route, Expo's scene draws no body: it is only this workspace's URL mirror, so moving to another
 * hosted route needs no navigator update (three synchronous navigator commits per tab switch, P03-WEB-TAB-SWITCH).
 * Current-route readers follow the workspace's URL (`currentRouteLocation`) until Expo itself moves. The
 * workspace matcher decodes each URL segment once; Expo must not serialize a hosted catch-all again, because
 * its catch-all serializer omits the outer escaping layer.
 */
function hostedRouteParams(path: string): Record<string, string> | null {
    const match = matchWorkspaceDestinationRoute(path);
    return match ? { ...match.params } : null;
}

function AppWindowCurrentRouteLocation({ children }: React.PropsWithChildren): React.ReactElement {
    const route = useWorkspaceFocusedRoute();
    const location = React.useMemo(() => {
        if (!route) return null;
        const href = hrefForDestinationRef(route.catalog, route.target);
        if (!href) return null;
        return readCurrentRouteLocation(href, hostedRouteParams(href.split(/[?#]/, 1)[0]!) ?? {});
    }, [route]);
    return <CurrentRouteLocationProvider value={location}>{children}</CurrentRouteLocationProvider>;
}

export function WorkspaceProvider(props: Readonly<{
    enabled: boolean;
    /**
     * Native phones keep their stack transport over the same tab and Action owner.
     * Web destinations retain their workspace host when only the viewport changes.
     */
    phone?: boolean;
    /** Authenticated public web flows may enter a destination before its shell is presented. */
    entry?: boolean;
    /** A web shell awaiting onboarding teardown must not lend its editable routes to Expo. */
    deferred?: boolean;
    /** Exact-scope local admission belongs to WorkspaceAppShellProvider. */
    restoreRetainedHome?: boolean;
    displayScope?: import('@/sync/domains/scope/serverAccountScope').ServerAccountScope | null;
    inputPending?: boolean;
    presentationCatalog?: readonly CompactAppDestination[];
    /** Once Account restore hands off, wait for a workspace-hosted launch destination to mount. */
    waitForLaunchBody?: boolean;
    appWindow?: Readonly<{ record: AppWindowRecord; initialTarget: DestinationRef; chrome?: 'full' | 'destination'; browser?: boolean }>;
    catalog: readonly CompactAppDestination[];
    children: React.ReactNode | ((navigation: WorkspaceNavigationContextValue) => React.ReactNode);
}>): React.ReactNode {
    // Metro defers import evaluation. Resolve the decision owner while the app
    // shell initializes, before any lazy destination can register a draft.
    if (!props.appWindow) installWorkspaceBrowserHistory();
    const { theme } = useUnistyles();
    const router = useRouter();
    const navigationRef = useNavigationContainerRef();
    const pathname = usePathname();
    const params = useGlobalSearchParams();
    const segments: readonly string[] = useSegments();
    const browserHref = React.useSyncExternalStore(props.appWindow ? subscribeNoBrowserHref : subscribeBrowserHref,
        props.appWindow ? readServerHref : readBrowserHref, readServerHref);
    const scope = useActiveServerAccountScope();
    const nativeWindows = useDesktopHostRoleAvailability('windows');
    const findSeedContext = useOptionalAppPaneFindSeedContext();
    const readPaneDriver = useOptionalPaneDriverReader();
    const paneSubscription = React.useContext(AppPaneContext);
    const appResourceNavigation = usePluginSurfaceDestinationNavigationBinding();
    const appResourceNavigationRef = React.useRef(appResourceNavigation);
    appResourceNavigationRef.current = appResourceNavigation;
    const findHandoff = findSeedContext?.fileFindSeedHandoff;
    const scopeKey = scope ? JSON.stringify([scope.serverId, scope.accountId]) : null;
    // Browser history is authoritative even when readiness changes before Expo updates its mirror.
    // Expo's own location. The workspace may lead it on the same route pattern (see `mirror`).
    const expoHref = workspaceRouteHref(pathname, params);
    const [mirrorLead, setMirrorLead] = React.useState<Readonly<{ href: string; expoHref: string; pathParams: Readonly<Record<string, string>> }> | null>(null);
    const lead = mirrorLead && mirrorLead.expoHref === expoHref ? mirrorLead : null;
    const currentRouteLocation = React.useMemo(() => lead ? readCurrentRouteLocation(lead.href, lead.pathParams) : null, [lead]);
    const routeHref = (() => {
        if (props.appWindow) return hrefForDestinationRef(props.catalog, props.appWindow.initialTarget) ?? '/';
        if (browserHref !== null) return browserHref;
        return expoHref;
    })();
    const inputPending = props.inputPending === true;
    const renderCatalog = inputPending ? props.presentationCatalog ?? props.catalog : props.catalog;
    const newSessionMode = useSetting('newSessionPresentationModeV1');
    const pageOverlay = Platform.OS === 'web' && isWorkspacePageOverlayRoute({
        pathname: routeHref.split(/[?#]/)[0]!, mode: newSessionMode, platformOs: Platform.OS,
    });
    const phone = props.phone === true && !props.enabled;
    const entry = props.entry === true && Platform.OS === 'web';
    // Width changes presentation, never the owner or lifetime of an admitted web destination.
    const routeDestination = React.useMemo(() => resolveDestinationRefFromHref(props.catalog, routeHref), [props.catalog, routeHref]);
    const routeMatch = routeDestination ? matchWorkspaceDestinationRoute(routeHref.split(/[?#]/)[0]!) : null;
    const routeSessionId = routeDestination?.kind === 'session' || routeDestination?.kind === 'sessionDetails'
        ? routeDestination.params.id
        : routeMatch?.routeKey.startsWith('session/') ? routeMatch.params.id : undefined;
    // An unqualified route's Home is decided by its route qualification, never by the focused Home.
    const routeServerId = routeDestination?.params.serverId || null;
    const visibilityResetVersion = React.useSyncExternalStore(subscribeSessionSurfaceVisibilityReset, getSessionSurfaceVisibilityResetVersion, getSessionSurfaceVisibilityResetVersion);
    // Publish demand before core readiness admits the retained body. Sync uses
    // this same route-priority owner for exact acquisition and list hydration.
    React.useLayoutEffect(() => {
        if (!routeSessionId) return;
        // An unqualified deep link starts its exact read with core restore when the route's Home
        // decision already has one answer, read once here; an ambiguous one waits for its body.
        setRouteAnchorSessionId(routeSessionId, routeServerId ?? createSessionRouteServerScope(
            { id: routeSessionId }, readRegisteredStorageState(), { homeServerIds: listSessionRouteHomeServerIds() },
        ).serverId);
        return () => clearRouteAnchorSessionId(routeSessionId);
    }, [routeServerId, routeSessionId, visibilityResetVersion]);
    // Deferred web admission precedes shell presentation during onboarding
    // teardown. Lending an editable body to Expo while the shell is absent
    // would consume its handoff before the retained host can take custody.
    // Native phones still lend their routes to the native stack.
    const canHostRoutes = props.enabled || entry || ((phone || props.deferred === true) && Platform.OS === 'web');
    const ownsHref = React.useCallback((href: string) => canHostRoutes
        && resolveDestinationRefFromHref(renderCatalog, href) !== null, [canHostRoutes, renderCatalog]);
    const ownsRoute = ownsHref(routeHref);
    const hostsMobileWeb = phone && Platform.OS === 'web' && (ownsRoute || pageOverlay);
    const hostsRoute = props.enabled || hostsMobileWeb || (entry && ownsRoute);
    const phoneTransport = phone && !hostsMobileWeb;
    const phoneTabHref = phone ? resolvePhoneWorkspaceTabHref(props.catalog, routeHref) : null;
    const [initialHref] = React.useState(() => phoneTransport ? phoneTabHref : routeHref);
    const [initialTab, setInitialTab] = React.useState(() => ({
        // Initial URL admission is a local preview, not membership in the shared intentional tab set.
        id: props.appWindow?.record.selectedAddress.kind === 'workspaceTab' ? props.appWindow.record.selectedAddress.tabId : randomUUID(),
        target: props.appWindow?.initialTarget ?? (initialHref ? resolveDestinationRefFromHref(props.catalog, initialHref) : null) ?? { kind: 'newTab', params: {} },
        pinned: false, preview: true,
    }));
    // The shell mounts while the Account restores, before the catalog that names the first URL. Until the
    // workspace restores its tabs, the first URL takes its destination once the catalog names it: restored
    // as a blank preview instead, it would stand at '/' and present Home's column for a frame.
    const initialTabRestored = React.useRef(false);
    if (!initialTabRestored.current && !props.appWindow && initialTab.target.kind === 'newTab' && initialHref) {
        const target = resolveDestinationRefFromHref(props.catalog, initialHref);
        if (target) setInitialTab({ ...initialTab, target });
    }
    const admissionCatalog = React.useRef(props.catalog);
    admissionCatalog.current = props.catalog;
    const singletonPolicyKey = React.useMemo(() => JSON.stringify([...workspaceSingletonDestinationIds(props.catalog)].sort()), [props.catalog]);
    const admitState = React.useCallback((state: WorkspaceState, retainedState?: WorkspaceState) => admitWorkspaceSingletonState(state, admissionCatalog.current, randomUUID, retainedState), [singletonPolicyKey]);
    const localOwner = useWorkspaceState({ initialTab, admitState, restoreRetainedHome: props.restoreRetainedHome, inputPending, windowId: props.appWindow?.record.layoutId,
        persistInitial: Boolean(props.appWindow) && !props.appWindow?.browser, persistLayout: !props.appWindow?.browser });
    React.useLayoutEffect(() => {
        if (localOwner.isRestored) initialTabRestored.current = true;
    }, [localOwner.isRestored]);
    const owner = useWorkspaceTabSync({ local: localOwner, catalog: props.catalog,
        initialTab: Platform.OS === 'web' && !props.appWindow ? initialTab : undefined,
        enabled: (!props.appWindow || props.appWindow.chrome === 'full') && (props.enabled || phone) });
    const displayDestination = React.useMemo(() => inputPending ? resolveDestinationRefFromHref(renderCatalog, routeHref) : null,
        [inputPending, renderCatalog, routeHref]);
    const displayLayout = useWorkspaceDisplayLayout(props.displayScope);
    const displayedState = React.useMemo(() => {
        if (!inputPending || !displayDestination) return owner.state;
        // The URL chooses the page. A saved tab at that exact address can give it
        // the same pane identity the live workspace will adopt after verification.
        if (displayLayout) {
            const sessionKey = workspaceRestoredSessionKey(displayDestination, props.displayScope);
            const matches = (target: DestinationRef) => sameDestinationRef(target, displayDestination)
                || (sessionKey !== null && workspaceRestoredSessionKey(target, props.displayScope) === sessionKey);
            const focused = displayLayout.groups[displayLayout.focusedGroupId];
            if (matches(displayLayout.tabs[focused.activeTabId].target)) return displayLayout;
            for (const group of Object.values(displayLayout.groups)) {
                const tabId = group.tabIds.find(id => matches(displayLayout.tabs[id].target));
                if (tabId) return reduceWorkspaceState(displayLayout, { type: 'activateTab', groupId: group.id, tabId });
            }
        }
        return createWorkspaceState({ ...initialTab, target: displayDestination });
    }, [displayDestination, displayLayout, initialTab, inputPending, owner.state, props.displayScope]);
    const [historyVersion, changed] = React.useReducer((value: number) => value + 1, 0);
    const [publishedTitles, setPublishedTitles] = React.useState<Readonly<{
        scopeKey: string | null; titles: Readonly<Record<string, WorkspaceDestinationTitle>>;
    }>>({ scopeKey, titles: {} });
    const destinationTitles = publishedTitles.scopeKey === scopeKey ? publishedTitles.titles : NO_DESTINATION_TITLES;
    const latest = React.useRef({ owner, router, catalog: props.catalog, inputPending, enabled: props.enabled, entry, phone, phoneTransport, hostsRoute, pageOverlay, scope, scopeKey, phoneTabHref, findSeedContext, destinationTitles, readPaneDriver, paneSubscription, pathname, segments, expoHref: '' });
    latest.current = { owner, router, catalog: props.catalog, inputPending, enabled: props.enabled, entry, phone, phoneTransport, hostsRoute, pageOverlay, scope, scopeKey, phoneTabHref, findSeedContext, destinationTitles, readPaneDriver, paneSubscription, pathname, segments, expoHref };
    const publishDestinationTitle = React.useCallback((tabId: string, ref: DestinationRef, title: string | null, source: WorkspaceDestinationTitle['source'] = 'fallback') => {
        // The body may finish an effect after navigation. Its old identity must
        // never name the new destination retained under the same tab key.
        if (latest.current.scopeKey !== scopeKey || latest.current.owner.getState().tabs[tabId]?.target !== ref) return () => {};
        // Approval subjects survive a cold layout restore; the Artifact still owns their live status.
        if (isApprovalInstanceRef(ref)) {
            const previous = latest.current.destinationTitles[tabId];
            if (source === 'fallback' && previous?.ref === ref && previous.source === 'page' && previous.title) return () => {};
            if (source === 'page' && title) latest.current.owner.dispatch({ type: 'setFallbackTitle', tabId, title });
        }
        setPublishedTitles(current => {
            const previous = current.scopeKey === scopeKey ? current.titles[tabId] : undefined;
            if (previous?.ref === ref && previous.title === title && previous.source === source) return current;
            return { scopeKey, titles: { ...(current.scopeKey === scopeKey ? current.titles : {}), [tabId]: {
                ref, title, source, ...(previous?.ref === ref && previous.redirectSource ? { redirectSource: previous.redirectSource } : {}),
            } } };
        });
        return () => setPublishedTitles(current => {
            if (current.scopeKey !== scopeKey || current.titles[tabId]?.ref !== ref || current.titles[tabId]?.title !== title || current.titles[tabId]?.source !== source) return current;
            const state = latest.current.owner.getState();
            // Keep the last known title through refresh and explicit close/reopen.
            // Replaced previews and destinations have no surviving title lifetime.
            if (latest.current.scopeKey === scopeKey && (state.tabs[tabId]?.target === ref
                || state.recentlyClosed.some(entry => entry.tab.id === tabId && entry.tab.target === ref))) return current;
            const next = { ...current.titles }; delete next[tabId]; return { scopeKey, titles: next };
        });
    }, [scopeKey]);
    const readDestinationTitles = React.useCallback(() => latest.current.destinationTitles, []);
    const [backSteps] = React.useState(() => ({ current: new Map<string, Readonly<{ consume: () => boolean; keepsPage: boolean }>>() }));
    // Expo's scene is only this workspace's URL mirror while the workspace hosts the route.
    const hostsActiveRoute = React.useRef(false);
    const canvasControlsRef = React.useRef<SplitCanvasHostControls | null>(null);
    const isCurrentUiOwner = React.useCallback(() => latest.current.scopeKey === scopeKey
        && latest.current.phoneTransport === phoneTransport
        && (latest.current.phone || latest.current.enabled || (entry && latest.current.entry))
        && latest.current.owner.isReady && !latest.current.inputPending, [entry, phoneTransport, scopeKey]);
    const runUiNavigation = React.useCallback((operation: () => void, keepsTab?: (tabId: string) => boolean) => {
        if (!isCurrentUiOwner()) return;
        runNavigation(() => { if (isCurrentUiOwner()) operation(); }, undefined, keepsTab);
    }, [isCurrentUiOwner]);
    const runtime = React.useMemo(() => {
        const activeTabId = () => {
            const state = latest.current.owner.getState();
            return state.groups[state.focusedGroupId].activeTabId;
        };
        const guardTraversal = (direction: -1 | 1, proceed: () => void, intent?: NavigationDepartureIntent, entry?: WorkspaceNavigationEntry) => {
            if (!isCurrentUiOwner()) return false;
            const step = direction === -1 ? backSteps.current.get(activeTabId()) : undefined;
            if (step?.keepsPage && step.consume()) return true;
            // A tab-local Back step can leave its editor before workspace history moves.
            const retainsDraft = entry && (direction !== -1 || !backSteps.current.has(activeTabId()))
                ? keepsTab(navigation => navigation.acceptUrl(hrefForDestinationRef(latest.current.catalog, entry.target) ?? '/', entry))
                : undefined;
            return runGuardedNavigation(() => {
                if (!isCurrentUiOwner()) return;
                if (direction === -1 && backSteps.current.get(activeTabId())?.consume()) return;
                proceed();
            }, intent, retainsDraft);
        };
        // Hosted web destinations keep their transport across width changes.
        const hostsBrowserHistory = !props.appWindow && !phoneTransport && Platform.OS === 'web' && typeof window !== 'undefined';
        const mirror = (href: string, entry?: WorkspaceNavigationEntry, transition?: WorkspacePageTransition, replace?: boolean) => {
            // Native owns this window's boot URL. Its workspace history is entirely local.
            if (props.appWindow) return;
            const projected = phoneTransport && entry?.target.kind === 'newTab' ? '/' : href;
            mounted.projectedHref = projected;
            // The browser transport has already written the URL, and hosted bodies read their tab's params, not
            // Expo's. While the workspace hosts the route, Expo's scene draws only navigation metadata, so moving
            // to any hosted route needs no navigator update: current-route readers follow the workspace's URL
            // (`currentRouteLocation`) until Expo itself moves (a route the workspace does not host).
            const path = projected.split(/[?#]/)[0]!;
            // Only a scene that draws no body (the workspace hosts it) may keep another instance's params.
            const routeParams = hostsBrowserHistory ? hostedRouteParams(path) : null;
            // The index also presents Welcome after credential removal. Hand it to Expo
            // when leaving another scene so its Settings navigator cannot publish a stale index.
            const pathParams = !hostsBrowserHistory ? null : path === latest.current.pathname ? routeParams ?? {}
                : path !== '/' && hostsActiveRoute.current ? routeParams : null;
            if (pathParams) {
                const { expoHref } = latest.current;
                setMirrorLead(projected === expoHref ? null : { href: projected, expoHref, pathParams });
                return;
            }
            setMirrorLead(null);
            if (phoneTransport && transition === 'finish') latest.current.router.dismissTo(projected as never);
            // A phone tab switch from one Session view to another moves the one Session screen (its retained views
            // stay mounted) instead of replacing it with a new screen. The stack position is the same as a replace.
            else if (phoneTransport && isSessionViewRoute(latest.current.pathname) && isSessionViewRoute(path)) {
                latest.current.router.navigate(projected as never, { dangerouslySingular: sessionScreenSingular });
            }
            // A page opened from another goes above it, so Back returns there; a tab switch keeps the stack position.
            else if (phoneTransport && ((transition === 'open' && !replace) || latest.current.phoneTabHref === null) && projected !== '/') {
                if (Platform.OS !== 'web' && entry?.target.kind === 'project'
                    && readProjectFileRouteTarget(entry.target.params) && navigationRef.isReady()) {
                    const source = navigationRef.getCurrentRoute() as Readonly<{ key: string }> | undefined;
                    if (source) {
                        const file = new URL(projected, 'https://happier.invalid');
                        file.searchParams.set(PROJECT_FILE_BACK_TO_ROUTE_PARAM, source.key);
                        latest.current.router.push((file.pathname + file.search + file.hash) as never);
                        return;
                    }
                }
                latest.current.router.push(projected as never);
            }
            else latest.current.router.replace(projected as never);
        };
        const browser = hostsBrowserHistory
            ? createWorkspaceBrowserTransport({
                history: window.history,
                getHref: () => `${window.location.pathname}${window.location.search}${window.location.hash}`,
                mirror, createId: randomUUID,
                accept: (href, entry, position) => adapter.acceptUrl(href, entry, position),
                guard: guardTraversal,
                needsGuard: (direction) => {
                    const guard = getActiveUnsavedChangesGuard();
                    return Boolean(guard && !guard.ignoreRef?.current
                        && (guard.isDirtyRef.current || guard.prepareGuard))
                        || (direction === -1 && backSteps.current.has(activeTabId()));
                },
            }) : null;
        let recentSessionPreviewKeepCount: number | undefined;
        const adapterInput: Parameters<typeof createWorkspaceNavigationAdapter>[0] = {
            getState: () => latest.current.owner.getState(),
            getCatalog: () => latest.current.catalog,
            getScope: () => latest.current.scope,
            getRecentSessionPreviewKeepCount: () => latest.current.phone ? 0
                : recentSessionPreviewKeepCount ??= loadSyncTuning().sessionTranscriptRetentionRecentKeepCount,
            prepareOpen: (source, destination, options) => {
                const facts = latest.current;
                const account = facts.scope;
                if (!mounted.initialized || (options.mode ?? 'preview') !== 'preview'
                    || source.groupId !== destination.groupId
                    || source.target.kind !== 'session' || destination.target.kind !== 'session'
                    || source.target.params.id === destination.target.params.id || !account
                    || !areServerAccountScopesEqual(account, getActiveServerAccountScope())
                    || !Object.keys(destination.target.params).every(key => key === 'id' || key === 'serverId' || key === 'accountId')) return;
                const sameAccount = (target: DestinationRef) => areServerProfileIdentifiersEquivalent(
                    target.params.serverId ?? account.serverId, account.serverId)
                    && (target.params.accountId ?? account.accountId) === account.accountId;
                if (!sameAccount(source.target) || !sameAccount(destination.target)) return;
                const state = facts.owner.getState();
                if (state.focusedGroupId !== source.groupId || state.groups[source.groupId]?.activeTabId !== source.tabId) return;
                const pane = facts.paneSubscription?.getSnapshot();
                const sourceScopeId = createSessionPaneScopeId(source.target.params.id, account.serverId, source.tabId);
                const destinationScopeId = createSessionPaneScopeId(destination.target.params.id, account.serverId, destination.tabId);
                const right = pane?.state.scopes[sourceScopeId]?.right;
                if (!pane || pane.state.activeScopeId !== sourceScopeId || !right?.isOpen
                    || right.selectedDestination?.kind !== 'plugin' || pane.state.scopes[destinationScopeId]) return;
                const selected = right.selectedDestination;
                const binding = facts.readPaneDriver?.(sourceScopeId)?.rightSidebarAdapter?.readContinuingDestination?.(selected);
                if (!binding || binding.targetKind !== 'app' || binding.container !== 'rightSidebarTab'
                    || binding.destination.pluginId !== selected.destination.pluginId
                    || binding.destination.localId !== selected.destination.localId) return;
                // Continue only the selection intent, not tabState, launch input, instance identity or custody.
                const selection = { kind: 'plugin' as const, destination: binding.destination };
                return opened => {
                    const current = latest.current;
                    if (current.scopeKey !== facts.scopeKey
                        || !areServerAccountScopesEqual(account, getActiveServerAccountScope())
                        || opened.tabId !== destination.tabId || opened.groupId !== destination.groupId
                        || !sameDestinationRef(opened.target, destination.target)) return;
                    const currentState = current.owner.getState();
                    if (currentState.focusedGroupId !== opened.groupId
                        || currentState.groups[opened.groupId]?.activeTabId !== opened.tabId
                        || !sameDestinationRef(currentState.tabs[opened.tabId].target, opened.target)) return;
                    const currentPane = current.paneSubscription?.getSnapshot();
                    if (!currentPane || currentPane.state.scopes[destinationScopeId]) return;
                    currentPane.dispatch({ type: 'activateScope', scopeId: destinationScopeId,
                        initialRight: { isOpen: true, activeTabId: null, selectedDestination: selection } });
                };
            },
            dispatch: (action) => {
                const owner = latest.current.owner;
                if (mounted.initialized) owner.dispatch(action);
                else owner.restoreAction(action);
            },
            transport: browser ?? { commit: (href, entry, replace, _position, transition) => mirror(href, entry, transition, replace) },
            createId: randomUUID, onChange: changed,
            resolveOpenHref: (href: string) => {
                const facts = latest.current;
                if (!facts.phone) return href;
                const projected = resolvePhoneWorkspaceTabHref(facts.catalog, href);
                // Hosted web retains explicit main-page routes; native main tabs
                // stay outside the workspace. Both present addressed phone panes.
                return facts.phoneTransport ? projected : projected ?? href;
            },
        };
        const adapter = createWorkspaceNavigationAdapter(adapterInput);
        /** Keeps a tab with unsaved work open through `move`; false when the move takes its page away. */
        const keepsTab = (move: WorkspaceMove) => (tabId: string): boolean => {
            // These present one page at a time: another tab unmounts this one.
            if (phoneTransport || props.appWindow?.chrome === 'destination'
                || workspaceMoveTabOutcome(adapterInput, tabId, move) !== 'kept') return false;
            // A later preview must not take its place.
            if (adapterInput.getState().tabs[tabId].preview) adapter.dispatch({ type: 'promoteTab', tabId });
            return true;
        };
        const runMove = (
            navigate: () => boolean | void | Promise<boolean | void>,
            move: WorkspaceMove,
            tabId?: string,
            isCurrent = isCurrentUiOwner,
        ) => {
            const addressedTarget = tabId && tabId !== activeTabId() && mountedTabHoldsUnsavedWork(tabId)
                && workspaceMoveTabOutcome(adapterInput, tabId, move) === 'departed'
                ? adapterInput.getState().tabs[tabId].target : undefined;
            return runGuardedNavigation(() => {
                const result = tabId && addressedTarget
                    ? runGuardedTabNavigation([tabId], navigate, {
                        isCurrent: () => {
                            const current = adapterInput.getState().tabs[tabId];
                            return isCurrent() && current !== undefined && sameDestinationRef(current.target, addressedTarget);
                        },
                    })
                    : navigate();
                if (result && typeof result !== 'boolean') return result.then(() => {});
            }, undefined, keepsTab(move));
        };
        const step = (direction: -1 | 1) => {
            if (!isCurrentUiOwner()) return;
            if (browser) adapter.step(direction);
            else guardTraversal(direction, () => adapter.step(direction), direction === -1 ? 'history' : undefined,
                stepWorkspaceNavigation(adapter.history, direction).entry ?? undefined);
        };
        const mounted = { adapter, keepsTab, runMove, step, browser, initialized: false, projectedHref: null as string | null,
            admittedWindowLocation: null as Readonly<{ href: string; backTarget: DestinationRef }> | null };
        return mounted;
    }, [isCurrentUiOwner, scopeKey, phoneTransport, navigationRef, Boolean(props.appWindow), props.appWindow?.chrome]);
    const routePathname = routeHref.split(/[?#]/, 1)[0];
    // The phone's dedicated Home is presented by Expo, outside the retained workspace catalog.
    const standaloneHome = routePathname === PHONE_HOME_ROUTE;
    const launchHref = routeDestination && props.waitForLaunchBody ? hrefForDestinationRef(props.catalog, routeDestination) : null;
    let launchPathname = standaloneHome ? PHONE_HOME_ROUTE : launchHref?.split(/[?#]/, 1)[0];
    // Cold phone admission can retain the Session body or select its projected Details page at the same URL.
    // Wait for the projected page only once the adapter has actually admitted it.
    if (launchHref && hostsMobileWeb && runtime.initialized && !inputPending && phoneTabHref) {
        const projectedPathname = phoneTabHref.split(/[?#]/, 1)[0];
        if (projectedPathname !== routePathname) {
            const { entries, index } = runtime.adapter.history;
            const target = entries[index]?.target;
            const admittedPathname = target && hrefForDestinationRef(props.catalog, target)?.split(/[?#]/, 1)[0];
            if (admittedPathname === projectedPathname) launchPathname = admittedPathname;
        }
    }
    const launchBodyMounted = useLaunchDestinationBodyMounted(launchPathname === '/' ? undefined : launchPathname);
    useLaunchCurtainHold(props.waitForLaunchBody === true && (ownsRoute || standaloneHome) && !launchBodyMounted);
    const eligible = (inputPending ? displayDestination : routeDestination) !== null;
    const appWindowRef = React.useRef(props.appWindow);
    appWindowRef.current = props.appWindow;
    const requestAppWindowOpen = React.useCallback((href: string): Promise<WorkspaceActionOutcome> | null => {
        const appWindow = appWindowRef.current;
        const scope = latest.current.scope;
        if (!appWindow || appWindow.chrome === 'full' || !scope || !isDesktopHost()) return null;
        const ref = runtime.adapter.resolveOpenTarget(href);
        const target = ref ? desktopSessionTargetForDestination(ref, scope)
            ?? { kind: 'destination' as const, href, serverId: scope.serverId, accountId: scope.accountId } : null;
        const address = appWindow.record.selectedAddress;
        if (!target || (target.kind === 'session' && address.kind === 'session' && target.sessionId === address.sessionId
            && target.serverId === appWindow.record.homeId && target.accountId === appWindow.record.accountId)
            || (ref && sameDestinationRef(ref, appWindow.initialTarget))) return null;
        // The window lifecycle owns the dirty decision and draft release. Its native
        // record publication, rather than this caller, commits the replacement target.
        return openDesktopAppWindow({ windowId: appWindow.record.windowId, target }).then(result => result.status === 'cancelled'
            ? workspaceActionFailure('workspace_navigation_cancelled') : { ok: true as const },
        () => workspaceActionFailure('workspace_destination_unavailable'));
    }, [runtime]);
    // Overlay routes (including direct /search) launch destinations through this
    // owner even though the overlay itself is not a retained workspace tab.
    const overlayRoute = resolveCurrentAppDestination(props.catalog, routeHref.split(/[?#]/)[0]!)?.activation === 'overlay';

    React.useEffect(() => {
        if (!(props.enabled || phone) || !owner.isReady || (!phone && !overlayRoute && (!eligible || !runtime.initialized))) return;
        // An overlay has no tab URL to adopt. Its Actions still persist changes
        // to the restored workspace instead of treating them as URL hydration.
        if (overlayRoute) runtime.initialized = true;
        let current = true;
        const execute = createWorkspaceActionAdapter({
            getState: () => latest.current.owner.getState(), navigation: runtime.adapter,
            readCanvas: () => canvasControlsRef.current, createId: randomUUID,
            readResourceContext: () => {
                const panes = latest.current.paneSubscription?.getSnapshot();
                const scopeId = panes?.getReadState().activeScopeId;
                const navigation = scopeId ? panes?.getDriver(scopeId)?.resourceNavigation : null;
                return { navigation: navigation ?? appResourceNavigationRef.current };
            },
            ...(latest.current.scope ? { owner: { ...latest.current.scope,
                layoutId: props.appWindow?.record.layoutId ?? localOwner.windowId ?? 'main' } } : {}),
            ...(paneSubscription && latest.current.scope ? { panes: {
                listTabs: () => {
                    const context = paneSubscription.getSnapshot();
                    return listPaneWindowTabs(context, { ...latest.current.scope!,
                        layoutId: props.appWindow?.record.layoutId ?? localOwner.windowId ?? 'main',
                        scopeIds: paneScopeIdsForWorkspaceTabs(context, Object.keys(latest.current.owner.getState().tabs)) });
                },
                activateTab: address => activatePaneWindowTab(paneSubscription.getSnapshot(), address),
                closeTab: address => closePaneWindowTab(paneSubscription.getSnapshot(), address),
                moveTab: (address, groupId, beforeTabId) => movePaneWindowTab(paneSubscription.getSnapshot(), address, groupId, beforeTabId),
            } } : {}),
            ...(nativeWindows?.kind === 'available' && latest.current.scope ? { appWindows: {
                scope: latest.current.scope,
                readWindows: () => getDesktopAppWindows(latest.current.scope!),
                activateWindow: windowId => focusDesktopAppWindow(windowId, latest.current.scope!),
                readLayouts: () => getDesktopAppWindowWorkspaceLayouts(latest.current.scope ?? undefined),
                readPresentations: getDesktopAppWindowTabPresentations,
                activateTab: focusDesktopAppWindowTab, returnTab: returnDesktopAppWindowTab, closeTab: closeDesktopAppWindowTab,
                moveTab: moveDesktopAppWindowTab,
                openHref: requestAppWindowOpen,
            } } : {}),
            readClosedTitle: entry => readDestinationInstanceTitle(latest.current.catalog, entry.tab.target, {
                publishedTitle: latest.current.destinationTitles[entry.tab.id], fallbackTitle: entry.fallbackTitle,
            }),
            phone,
            openFileInPlace: (file, tabId) => {
                if (file.target.kind !== 'session' || !file.target.serverId) return false;
                const state = latest.current.owner.getState();
                const activeTabId = state.groups[state.focusedGroupId].activeTabId;
                const retained = state.tabs[activeTabId]?.target;
                if ((tabId && tabId !== activeTabId) || (retained?.kind !== 'session' && retained?.kind !== 'sessionDetails')
                    || retained.params.id !== file.target.sessionId
                    || !areServerProfileIdentifiersEquivalent(retained.params.serverId, file.target.serverId)) return false;
                const driver = latest.current.readPaneDriver?.(createSessionPaneScopeId(file.target.sessionId, file.target.serverId, tabId));
                if (driver?.surfaceScope?.targetKind !== 'session' || driver.surfaceScope.sessionId !== file.target.sessionId
                    || !areServerProfileIdentifiersEquivalent(driver.surfaceScope.serverId, file.target.serverId)) return false;
                const { target: _target, ...resource } = file;
                return driver.openResource?.({ kind: 'file', ...resource }, { intent: 'preview', present: false }) === true;
            },
            ...(findHandoff ? { chatFind: { handoff: findHandoff, resolveAuthority: (serverId: string) =>
                latest.current.findSeedContext?.fileFindSeedAccountBindings.get(resolveServerProfileScopeIdForIdentifier(serverId)) ?? null } } : {}),
        });
        const retire = registerMountedWorkspaceAction(async (request) => {
            const isCurrent = () => current && isCurrentUiOwner();
            if (!isCurrent()) return workspaceActionFailure('workspace_unavailable');
            if (request.signal?.aborted) return workspaceActionFailure('action_cancelled');
            const presented = execute.presented(request.actionId, request.input, request.context);
            if (presented) return await presented;
            const state = latest.current.owner.getState();
            const addressOwner = latest.current.scope ? { ...latest.current.scope,
                layoutId: props.appWindow?.record.layoutId ?? localOwner.windowId ?? 'main' } : undefined;
            const closing = selectWorkspaceTabsToClose(state, request.actionId, request.input, addressOwner);
            if (closing) {
                if (!closing.tabIds.length) return execute(request.actionId, request.input, request.context);
                let outcome: WorkspaceActionOutcome = workspaceActionFailure('workspace_navigation_cancelled');
                await runGuardedTabNavigation(closing.tabIds, async () => {
                    const selection = selectWorkspaceTabsToClose(latest.current.owner.getState(), request.actionId, request.input, addressOwner);
                    if (!selection || selection.groupId !== closing.groupId || selection.tabIds.length !== closing.tabIds.length
                        || selection.tabIds.some((id, index) => id !== closing.tabIds[index])) return false;
                    if (phone) runtime.initialized = true;
                    outcome = await execute(request.actionId, request.input, request.context);
                    return outcome.ok;
                }, {
                    includeActiveGuard: state.focusedGroupId === closing.groupId
                        && closing.tabIds.includes(state.groups[closing.groupId].activeTabId),
                    isCurrent: () => isCurrent() && !request.signal?.aborted && closing.tabIds.every(id => {
                        const tab = latest.current.owner.getState().tabs[id];
                        return tab && sameDestinationRef(tab.target, state.tabs[id].target);
                    }),
                });
                return !isCurrent() ? workspaceActionFailure('workspace_unavailable')
                    : request.signal?.aborted ? workspaceActionFailure('action_cancelled') : outcome;
            }
            const navigates = request.actionId === 'workspace.tabs.open' || request.actionId === 'workspace.tabs.activate'
                || request.actionId === 'workspace.tabs.move'
                || request.actionId === 'workspace.tabs.reopen'
                || request.actionId === 'workspace.groups.focus' || request.actionId === 'workspace.split';
            if (!navigates) return execute(request.actionId, request.input, request.context);
            let outcome: WorkspaceActionOutcome | undefined;
            const addressedTabId = request.actionId === 'workspace.tabs.open' && request.input && typeof request.input === 'object'
                && 'tabId' in request.input && typeof request.input.tabId === 'string' ? request.input.tabId : undefined;
            await runtime.runMove(async () => {
                if (phone && isCurrent() && !request.signal?.aborted) runtime.initialized = true;
                outcome = !isCurrent() ? workspaceActionFailure('workspace_unavailable')
                    : request.signal?.aborted ? workspaceActionFailure('action_cancelled')
                        : await execute(request.actionId, request.input, request.context);
                return outcome.ok;
            }, (navigation, getState) => {
                const planned = createWorkspaceActionAdapter({ getState, navigation, readCanvas: () => canvasControlsRef.current,
                    createId: randomUUID, phone })(request.actionId, request.input, request.context);
                return 'ok' in planned && planned.ok;
            }, addressedTabId, () => isCurrent() && !request.signal?.aborted);
            return outcome ?? (!isCurrent() ? workspaceActionFailure('workspace_unavailable')
                : request.signal?.aborted ? workspaceActionFailure('action_cancelled')
                    : workspaceActionFailure('workspace_navigation_cancelled'));
        });
        return () => { current = false; retire(); };
    }, [eligible, findHandoff, isCurrentUiOwner, localOwner.windowId, owner.isReady, overlayRoute, phone, props.enabled,
        props.appWindow?.record.layoutId, nativeWindows?.kind, paneSubscription, requestAppWindowOpen, runtime, scopeKey]);

    React.useLayoutEffect(() => {
        // During Account restore Expo can serialize its index before the tab owner
        // is ready. The admitted browser entry survives that mirror and its later echoes.
        if (ownsRoute && !runtime.initialized) return runtime.browser?.retainCurrentHref();
    }, [ownsRoute, runtime]);

    const appWindowRecord = props.appWindow?.record;
    React.useLayoutEffect(() => {
        const entryHref = runtime.browser?.readAdmittedHref();
        if (!hostsRoute && !entryHref) {
            runtime.projectedHref = null;
            setMirrorLead(null);
            return;
        }
        // A nested Expo navigator can briefly mirror its parent while mounting
        // the requested child. Keep the workspace's explicit URL until Expo
        // acknowledges that child; our own browser write is not that acknowledgement.
        const projectedHref = entryHref ?? runtime.projectedHref;
        if (runtime.browser && projectedHref) {
            const projectedPath = projectedHref.split(/[?#]/)[0]!;
            const currentPath = routeHref.split(/[?#]/)[0]!;
            if (!entryHref && routeHref !== projectedHref && (currentPath === '/' || projectedPath.startsWith(`${currentPath}/`))) {
                runtime.browser.enterHref(projectedHref, true);
                return;
            }
            // The exact URL we just projected still denotes its selected tab.
            // At '/' that may be New Tab rather than the catalog's Sessions page.
            // A child mirror can arrive before restoration. Keep the intent
            // until its Account owner can adopt that destination.
            if (routeHref === projectedHref && pathname === projectedPath && runtime.initialized) {
                // Expo can publish the child before publishing its parent. Keep the
                // admitted entry until navigation actually leaves it.
                runtime.projectedHref = null;
                return;
            }
            if (routeHref !== projectedHref) {
                runtime.projectedHref = null;
            }
        }
        // An overlay opened straight from its address has nothing under it yet. Home comes in there as at '/'.
        const opensOverHome = pageOverlay && !runtime.initialized;
        if (inputPending || !hostsRoute || !owner.isReady || (!eligible && !opensOverHome)) return;
        const backTarget = appWindowRecord?.backTarget;
        if (backTarget) {
            const admitted = runtime.admittedWindowLocation;
            // Focusing an existing native window publishes its address again.
            if (!admitted || admitted.href !== routeHref || !sameDestinationRef(admitted.backTarget, backTarget)) {
                runtime.adapter.initialize(routeHref, { backTarget });
                runtime.admittedWindowLocation = { href: routeHref, backTarget };
                runtime.initialized = true;
            }
            return;
        }
        runtime.admittedWindowLocation = null;
        if (!runtime.initialized) {
            // A Home window has no addressed destination; its restored layout owns the selection.
            const state = owner.getState();
            const retainedHref = appWindowRef.current?.record.selectedAddress.kind === 'home'
                ? hrefForDestinationRef(latest.current.catalog, state.tabs[state.groups[state.focusedGroupId].activeTabId].target) : null;
            const unresolvedTabId = !appWindowRef.current && initialTab.target.kind === 'newTab' ? initialTab.id : undefined;
            runtime.adapter.initialize(retainedHref ?? (opensOverHome ? '/' : routeHref), { unresolvedTabId,
                presentedTabId: Platform.OS === 'web' && !appWindowRef.current ? initialTab.id : undefined });
            // The address is still the overlay's own: leaving it for Home must not be held back as Home's mounting parent.
            if (opensOverHome) setAdmittedWorkspaceEntryHref(null);
            runtime.initialized = true;
        } else if (runtime.projectedHref === routeHref) {
            if (!runtime.browser) runtime.projectedHref = null;
        } else {
            // A different browser URL retires the preceding Expo mirror. Returning
            // to that old URL is fresh navigation and must update the retained Home.
            runtime.projectedHref = null;
            runtime.adapter.acceptUrl(routeHref);
        }
    }, [appWindowRecord, eligible, owner.isReady, hostsRoute, initialTab, inputPending, pageOverlay, pathname, routeHref, runtime]);

    React.useLayoutEffect(() => {
        if (Platform.OS !== 'web' || props.appWindow) return;
        return bindWorkspaceBrowserHistory({
            acceptPopState: hostsRoute && owner.isReady ? runtime.browser?.acceptPopState : undefined,
            hasBrowserBackLayer,
            dispatchBrowserBackToLayerStack,
        });
    }, [owner.isReady, hostsRoute, runtime, props.appWindow]);

    // An open workspace holds its page's address against Expo's parent index. Once its Account
    // is gone, that index is where the person is, so the address goes with the workspace.
    const workspaceOpen = props.enabled || hostsMobileWeb;
    const workspaceWasOpen = React.useRef(false);
    React.useLayoutEffect(() => {
        if (workspaceWasOpen.current && !hostsRoute) setAdmittedWorkspaceEntryHref(null);
        workspaceWasOpen.current = workspaceOpen;
    }, [hostsRoute, workspaceOpen]);

    // The phone records what is on screen as its one preview (or the tab it already is). It never
    // writes browser history: tab switches move the phone's stack, and only explicit opens become synced tabs.
    React.useLayoutEffect(() => {
        if (!phoneTransport || !owner.isReady) return;
        if (phoneTabHref) runtime.adapter.acceptNativeStackHref(phoneTabHref);
        if (phoneTabHref || eligible) runtime.initialized = true;
    }, [eligible, owner.isReady, phoneTransport, phoneTabHref, runtime]);
    const activateTab = React.useCallback((groupId: string, tabId: string) => {
        if (!isCurrentUiOwner()) return;
        const state = latest.current.owner.getState();
        // Pointer/focus events inside a leaf re-assert its active tab. They are
        // not departures and must not ask to discard that tab's unsaved work.
        // Off-tab phone screens still need to project the retained tab back onto the stack.
        if (state.focusedGroupId === groupId && state.groups[groupId]?.activeTabId === tabId
            && (!phoneTransport || latest.current.phoneTabHref !== null)) return;
        runUiNavigation(() => {
            runtime.initialized = true;
            runtime.adapter.activateTab(groupId, tabId);
        }, runtime.keepsTab(navigation => navigation.activateTab(groupId, tabId)));
    }, [isCurrentUiOwner, phoneTransport, runUiNavigation, runtime]);
    const closeTabs = React.useCallback((groupId: string, tabIds: readonly string[], bulk: boolean) => {
        if (!isCurrentUiOwner()) return;
        const state = latest.current.owner.getState();
        const group = state.groups[groupId];
        if (!group) return;
        const closingIds = bulk ? selectWorkspaceClosableTabIds(state, groupId, tabIds) : tabIds.filter(id => group.tabIds.includes(id));
        if (!closingIds.length) return;
        const result = runGuardedTabNavigation(closingIds, () => {
            runtime.initialized = true;
            if (bulk) runtime.adapter.closeTabs(groupId, closingIds);
            else runtime.adapter.closeTab(groupId, closingIds[0]);
        }, {
            includeActiveGuard: state.focusedGroupId === groupId && closingIds.includes(group.activeTabId),
            isCurrent: () => isCurrentUiOwner() && closingIds.every(id => {
                const current = latest.current.owner.getState();
                const tab = current.tabs[id];
                return current.groups[groupId]?.tabIds.includes(id) && tab && sameDestinationRef(tab.target, state.tabs[id].target);
            }),
        });
        if (result !== true) fireAndForget(result, { tag: 'Workspace.closeTabs' });
    }, [isCurrentUiOwner, runtime]);
    // A tab whose Project is gone leaves the strip once the Project census says so (QA-PROJECTS D13); the tab on
    // screen keeps its own not-found page. Project rows change rarely, so this runs only on their publication.
    React.useEffect(() => {
        const drop = () => {
            if (!isCurrentUiOwner()) return;
            const state = readRegisteredStorageState();
            if (!state) return;
            for (const { groupId, tabIds } of selectWorkspaceTabsForGoneDestinations(latest.current.owner.getState(),
                target => isProjectDestinationKnownGone(target, state))) runtime.adapter.closeTabs(groupId, tabIds);
        };
        drop();
        return subscribeRegisteredStorageState(drop, { projectAccountRows: true, profileScope: true });
    }, [isCurrentUiOwner, runtime]);
    const openHref = React.useCallback((href: string, options?: WorkspaceOpenOptions) => {
        if (latest.current.inputPending) return false;
        // This callback can arrive before React publishes the authenticated presentation.
        if (options?.admittedEntry && runtime.browser && resolveDestinationRefFromHref(latest.current.catalog, href)) {
            runtime.browser.enterHref(href, true, true);
            return true;
        }
        const canEnter = () => entry && latest.current.entry && latest.current.scopeKey === scopeKey
            && latest.current.phoneTransport === phoneTransport && runtime.browser !== null;
        if (canEnter() && resolveDestinationRefFromHref(latest.current.catalog, href)) {
            // Exact-Home refresh can finish while the scoped layout is still
            // hydrating. Browser custody retains the intent; normal restoration
            // admits that URL once ready, without lending it to Expo's index.
            runNavigation(() => {
                if (!canEnter()) return;
                if (!latest.current.owner.isReady) runtime.browser?.enterHref(href, options?.replace === true, true);
                else {
                    runtime.initialized = true;
                    runtime.adapter.openHref(href, options);
                }
            });
            return true;
        }
        if (!isCurrentUiOwner() || !latest.current.hostsRoute
            || !resolveDestinationRefFromHref(latest.current.catalog, href)) {
            // The main tabs' shared root is no workspace section: selecting it leaves the one the person was in.
            if (options?.section && href.split(/[?#]/, 1)[0] === '/') runtime.adapter.clearSection();
            return false;
        }
        const presented = requestAppWindowOpen(href);
        if (presented) {
            fireAndForget(presented.then(result => { if (result.ok) options?.onOpened?.(); }), { tag: 'Workspace.windowNavigation' });
            return true;
        }
        const open: WorkspaceMove = navigation => {
            // Associate Expo's Wizard entry with its underlying destination before opening a page above it.
            const retainOverlaySource = latest.current.pageOverlay && !options?.replace && (options?.mode ?? 'preview') === 'preview';
            return navigation.openHref(href, retainOverlaySource ? { ...options, retainOverlaySource: true } : options);
        };
        const result = runtime.runMove(() => {
            if (!isCurrentUiOwner()) return false;
            let opened = false;
            React.startTransition(() => {
                runtime.initialized = true;
                opened = open(runtime.adapter, latest.current.owner.getState) !== false;
            });
            return opened;
        }, open, options?.tabId);
        if (result !== true) fireAndForget(result, { tag: 'Workspace.navigation' });
        return true;
    }, [entry, isCurrentUiOwner, phoneTransport, requestAppWindowOpen, runtime, scopeKey]);
    const nativeAppWindow = Boolean(props.appWindow && !props.appWindow.browser);
    const tabNavigations = React.useMemo(() => new Map<string, DestinationNavigation>(), [runtime, nativeAppWindow]);
    const navigationForTab = React.useCallback((tabId: string): DestinationNavigation => {
        const existing = tabNavigations.get(tabId);
        if (existing) return existing;
        const navigate = (href: Parameters<typeof router.push>[0], replace: boolean, automatic = false) => {
            if (!isCurrentUiOwner()) return;
            const resolved = resolveHref(href);
            const source = latest.current.owner.getState().tabs[tabId]?.target;
            const published = latest.current.destinationTitles[tabId];
            const redirectSource = published && published.ref === source ? published.redirectSource ?? source : source;
            if (!openHref(resolved, { tabId, replace, ...(automatic && redirectSource ? { onOpened: () => {
                const ref = latest.current.owner.getState().tabs[tabId]?.target;
                if (!ref || !isCurrentUiOwner()) return;
                setPublishedTitles(current => ({ scopeKey, titles: {
                    ...(current.scopeKey === scopeKey ? current.titles : {}),
                    [tabId]: { ref, title: null, source: 'fallback', redirectSource },
                } }));
            } } : {}) })) {
                runUiNavigation(() => replace ? latest.current.router.replace(href) : latest.current.router.push(href));
            }
        };
        const retainCurrent = () => {
            if (!isCurrentUiOwner() || !latest.current.owner.getState().tabs[tabId]?.preview) return;
            runtime.adapter.dispatch({ type: 'promoteTab', tabId });
        };
        const back = () => runtime.step(-1);
        const canReturnToRetained = () => isCurrentUiOwner() && runtime.adapter.canReturnToRetained(tabId);
        const navigation: DestinationNavigation = {
            isFocusedDestination: (ref) => {
                if (!isCurrentUiOwner()) return false;
                const state = latest.current.owner.getState();
                const target = state.tabs[tabId]?.target;
                return state.groups[state.focusedGroupId]?.activeTabId === tabId
                    && target !== undefined && sameDestinationRef(target, ref);
            },
            setCurrentParams: (ref, values) => {
                if (!isCurrentUiOwner()) return;
                const current = latest.current.owner.getState().tabs[tabId]?.target;
                if (current && sameDestinationRef(current, ref)) runtime.adapter.setParams(tabId, values);
            },
            retainCurrent,
            persistDraftPreview: () => {
                if (isCurrentUiOwner()) latest.current.owner.persistDraftPreview(tabId);
            },
            push: (href) => navigate(href, false),
            pushRetainingCurrent: (href) => {
                if (!isCurrentUiOwner()) return;
                const resolved = resolveHref(href);
                if (!resolveDestinationRefFromHref(latest.current.catalog, resolved)) return;
                const presented = requestAppWindowOpen(resolved);
                if (presented) {
                    fireAndForget(presented.then(() => {}), { tag: 'Workspace.windowNavigation' });
                    return;
                }
                const state = latest.current.owner.getState();
                const group = Object.values(state.groups).find(candidate => candidate.tabIds.includes(tabId));
                if (!group) return;
                // No departure guard: the editor keeps its identity, local state and dirty baseline.
                // Promotion prevents a later preview open from retiring that retained draft.
                retainCurrent();
                runtime.adapter.openHref(resolved, { mode: 'newTab', groupId: group.id, reuseExisting: true,
                    retainedFromTabId: tabId });
            },
            replace: (href) => navigate(href, true),
            redirect: (href) => navigate(href, true, true),
            back,
            canReturnToRetained,
            ...(nativeAppWindow ? {
                readBackTarget: (target: DestinationRef) => isCurrentUiOwner() ? runtime.adapter.readBackTargetInTab(tabId, target) : undefined,
            } : {}),
            readBackPlace: (current) => {
                // A native phone steps back through its own stack, which this history doesn't follow.
                if (latest.current.phoneTransport || !isCurrentUiOwner()) return undefined;
                const target = runtime.adapter.readBackTarget(tabId, current);
                return target && { target, title: readDestinationInstanceTitle(latest.current.catalog, target) };
            },
            openTemporaryPage: (href, stage) => {
                if (!isCurrentUiOwner()) return false;
                let finish: (() => boolean) | null = null;
                const finishFromEditor = async () => {
                    let closed = false;
                    await runGuardedNavigation(() => {
                        if (isCurrentUiOwner()) closed = finish?.() ?? false;
                    });
                    return closed;
                };
                finish = runtime.adapter.openTemporaryPage(href, tabId, (editorTabId) => stage({ tabId: editorTabId, finish: finishFromEditor }));
                return finish !== null;
            },
            returnToRetained: () => {
                if (!canReturnToRetained()) return false;
                back();
                return true;
            },
            returnTo: (href) => {
                if (!isCurrentUiOwner() || !runtime.adapter.leadsBackTo(tabId, resolveHref(href))) return false;
                back();
                return true;
            },
            canGoBack: () => runtime.adapter.canGoBack,
            setParams: (values, history) => { if (isCurrentUiOwner()) runtime.adapter.setParams(tabId, values, history); },
        };
        tabNavigations.set(tabId, navigation);
        return navigation;
    }, [isCurrentUiOwner, nativeAppWindow, openHref, requestAppWindowOpen, runUiNavigation, runtime, tabNavigations]);
    const phoneOnTab = phoneTabHref !== null;
    const phoneControls = React.useMemo<WorkspacePhoneControls | null>(() => {
        if (!phone || !owner.isReady) return null;
        return {
            catalog: props.catalog,
            onTab: phoneOnTab,
            openHref: (href, mode, onOpened) => {
                const tabHref = resolvePhoneWorkspaceTabHref(latest.current.catalog, href);
                if (!tabHref) return false;
                const open: WorkspaceMove = navigation => navigation.openHref(tabHref, { mode, onOpened, retainSourceTab: mode === 'preview' });
                runUiNavigation(() => {
                    runtime.initialized = true;
                    open(runtime.adapter, latest.current.owner.getState);
                }, runtime.keepsTab(open));
                return true;
            },
            activateTab: (tabId) => {
                const state = latest.current.owner.getState();
                const group = Object.values(state.groups).find((item) => item.tabIds.includes(tabId));
                if (group) activateTab(group.id, tabId);
            },
            closeTab: (tabId) => {
                if (!isCurrentUiOwner()) return;
                const state = latest.current.owner.getState();
                if (!state.tabs[tabId]) return;
                fireAndForget(executeWorkspaceUiAction({ actionId: 'workspace.tabs.close', input: { tabId } }, href => {
                    const focused = latest.current.owner.getState();
                    const navigation = navigationForTab(focused.groups[focused.focusedGroupId].activeTabId);
                    (navigation.pushRetainingCurrent ?? navigation.push)(href);
                }), { tag: 'Workspace.phone.close' });
            },
        };
    }, [activateTab, isCurrentUiOwner, navigationForTab, owner.isReady, phone, phoneOnTab, props.catalog, runUiNavigation, runtime]);
    React.useEffect(() => {
        if (!props.enabled || !owner.isReady || !scope || !isDesktopHost()) return;
        return registerDesktopAppWindowWorkspace({
            windowId: props.appWindow?.record.windowId ?? localOwner.windowId,
            layoutId: props.appWindow?.record.layoutId ?? localOwner.windowId ?? undefined,
            scope, getState: owner.getState, dispatch: owner.dispatch, catalog: props.catalog,
            ...(paneSubscription ? { panes: {
                list: address => listPaneWindowTabs(paneSubscription.getSnapshot(), { ...address, scopeIds: [address.scopeId] }),
                prepare: address => preparePaneTabWindowTransfer(paneSubscription.getSnapshot(), address),
                resolveTarget: address => resolvePaneTabWindowTarget(paneSubscription.getSnapshot(), address),
                setPresentation: (address, windowId) => setPaneTabWindowPresentation(paneSubscription.getSnapshot(), address, windowId),
                clearPresentations: windowId => clearPaneTabWindowPresentations(paneSubscription.getSnapshot(), windowId),
                activate: address => activatePaneWindowTab(paneSubscription.getSnapshot(), address),
                close: address => closePaneWindowTab(paneSubscription.getSnapshot(), address, { prepared: true }),
                move: (address, groupId, beforeTabId, beforeMove) => movePaneWindowTab(paneSubscription.getSnapshot(), address, groupId, beforeTabId, beforeMove),
            } } : {}),
            activateTab: tabId => {
                const group = Object.values(latest.current.owner.getState().groups).find(group => group.tabIds.includes(tabId));
                if (group) activateTab(group.id, tabId);
            },
            placementMetrics: { cascadeOffset: theme.space.s24, screenInset: theme.space.s24 },
            onRestoreError: (_error, retry) => { Modal.alert(t('common.error'), t('errors.operationFailed'), retry ? [
                { text: t('common.cancel'), style: 'cancel' },
                { text: t('common.retry'), onPress: retry },
            ] : undefined); },
        });
    }, [activateTab, localOwner.windowId, owner.dispatch, owner.getState, owner.isReady, props.appWindow?.record.layoutId,
        props.appWindow?.record.windowId, props.catalog, props.enabled, scope, paneSubscription, theme.space.s24]);
    // Operations keep their identity across tab, title and history publications, so a reader that selects one (a back
    // step, a reuse lookup, a pane dispatch) does not render for a Session side tab's `right=` write.
    const findOpenHref = React.useCallback((href: string) => isCurrentUiOwner() ? runtime.adapter.findOpenHref(href) : null,
        [isCurrentUiOwner, runtime]);
    const registerBackStep = React.useCallback((tabId: string, consume: () => boolean, keepsPage = false) => {
        const step = { consume, keepsPage };
        backSteps.current.set(tabId, step);
        return () => { if (backSteps.current.get(tabId) === step) backSteps.current.delete(tabId); };
    }, []);
    const closeTab = React.useCallback((groupId: string, tabId: string) => closeTabs(groupId, [tabId], false), [closeTabs]);
    const closeTabsTogether = React.useCallback((groupId: string, tabIds: readonly string[]) => closeTabs(groupId, tabIds, true), [closeTabs]);
    const dispatch = React.useCallback((action: WorkspaceAction) => {
        if (!isCurrentUiOwner()) return;
        if (action.type === 'activateTab') {
            activateTab(action.groupId, action.tabId);
            return;
        }
        if (action.type === 'focusGroup') {
            const { owner, scope } = latest.current;
            const state = owner.getState();
            const group = state.groups[action.groupId];
            // Focus can return to a leaf before it renders the tab just selected.
            if (!group || group.id === state.focusedGroupId) return;
            const { activeTabId } = selectWorkspaceVisibleGroup(state, group, {
                scope: scope ?? undefined,
                windowId: props.appWindow?.record.windowId ?? 'main',
                placedTabs: getDesktopAppWindowPlacedTabs(),
                transferringTabIds: getDesktopAppWindowTransfers(),
            });
            if (activeTabId) activateTab(group.id, activeTabId);
            return;
        }
        if (action.type === 'openTab'
            || action.type === 'moveTab' || action.type === 'splitTab' || action.type === 'reopenTab') runUiNavigation(() => runtime.adapter.dispatch(action), runtime.keepsTab(navigation => navigation.dispatch(action)));
        else runtime.adapter.dispatch(action);
    }, [activateTab, isCurrentUiOwner, props.appWindow?.record.windowId, runUiNavigation, runtime]);
    const back = React.useCallback(() => runtime.step(-1), [runtime]);
    const forward = React.useCallback(() => runtime.step(1), [runtime]);
    const navigation = React.useMemo<WorkspaceNavigationContextValue>(() => ({
        desktopPresentation: scope ? { ...scope, windowId: props.appWindow?.record.windowId ?? 'main',
            layoutId: props.appWindow?.record.layoutId ?? localOwner.windowId ?? undefined } : undefined,
        // Scoped restoration grants the retained host custody synchronously.
        // Transport initialization adopts the URL in a layout effect; it is
        // not another hydration barrier on a ready remount.
        // A navigation accepted from Search already belongs to this workspace
        // while Expo still presents the overlay's previous URL.
        active: hostsRoute && (inputPending || owner.isRestored) && (eligible || (pageOverlay && runtime.initialized)
            || (overlayRoute && runtime.projectedHref !== null)),
        // Expo portals the route modal above the retained workspace. Its URL
        // must not replace the background destination or withdraw its column.
        overlayActive: pageOverlay,
        ownsRoute,
        launchPathname,
        sectionPathname: runtime.adapter.sectionPathname,
        phone: phoneControls,
        inputPending,
        state: displayedState,
        catalog: renderCatalog,
        readDestinationTitles, publishDestinationTitle,
        canvasControlsRef,
        canGoBack: runtime.adapter.canGoBack, canGoForward: runtime.adapter.canGoForward,
        openHref, navigationForTab,
        findOpenHref, registerBackStep, activateTab,
        closeTab, closeTabs: closeTabsTogether, dispatch, back, forward,
    }), [activateTab, back, closeTab, closeTabsTogether, dispatch, findOpenHref, forward, registerBackStep, readDestinationTitles, publishDestinationTitle, eligible, historyVersion, hostsRoute, navigationForTab, openHref, overlayRoute, pageOverlay, ownsRoute, launchPathname, phoneControls, owner.isRestored, displayedState, inputPending, localOwner.windowId, props.appWindow?.record.layoutId, props.appWindow?.record.windowId, renderCatalog, runtime, scope]);
    hostsActiveRoute.current = navigation.active;
    const content = <><WorkspaceWindowTitle />{typeof props.children === 'function' ? props.children(navigation) : props.children}</>;
    return <WorkspaceRouteHostingContext.Provider value={ownsHref}>
        <WorkspaceNavigationProvider value={navigation} tabSyncStatus={owner.tabSyncStatus} routePathname={pathname} routeParams={params} destinationTitles={destinationTitles}>
            {props.appWindow ? <AppWindowCurrentRouteLocation>{content}</AppWindowCurrentRouteLocation>
                : <CurrentRouteLocationProvider value={currentRouteLocation}>{content}</CurrentRouteLocationProvider>}
        </WorkspaceNavigationProvider>
    </WorkspaceRouteHostingContext.Provider>;
}
