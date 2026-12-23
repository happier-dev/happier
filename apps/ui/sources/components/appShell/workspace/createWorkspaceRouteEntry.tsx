import * as React from 'react';
import { Stack as ExpoStack, useLocalSearchParams, usePathname, type Href } from 'expo-router';
import { Platform, View } from 'react-native';
import { PaneHeaderScrollScope, PaneHeaderShade } from '@/components/appShell/panes/paneHeaderScroll';
import { useRouteNode } from 'expo-router/build/Route';
import { resolveHref } from 'expo-router/build/link/href';
import { useOptionalWorkspaceNavigation, useWorkspaceNavigationActive, type WorkspaceNavigationContextValue } from './WorkspaceNavigationContext';
import { DestinationTitlePublication, useDestinationInstanceKey, useDestinationParams } from './DestinationInstanceHost';
import { NativeDestinationIdentityContext } from './destinationInstanceContext';
import { sameDestinationRef } from './workspaceState';
import { resolveDestinationRefFromHref } from '../destinations/compactAppDestinationCatalog';
import { WorkspaceRouteHostingContext } from './WorkspaceRouteHostingContext';
import { DestinationBodyLoading } from './DestinationBodyLoading';
import { workspaceRouteFiles, workspaceRouteHref } from './workspaceRoutes';
import { useRootStackRouteOptions } from '@/components/navigation/root/useRootStackRouteOptions';
import { resolveRootStackRouteOptions } from '@/components/navigation/root/rootStackRouteOptions';
import { NavigationTitleChromeProvider, useNavigationChromeShowsBack, useNavigationTitleChromeShowsTitle } from '@/components/ui/layout/navigationTitleChrome';
import { useOptionalScreenIsFocused } from '@/utils/navigation/useOptionalScreenIsFocused';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

const WORKSPACE_MIRROR_SCREEN_OPTIONS = { headerShown: false } as const;

/** Whether this Expo scene is only the URL mirror of a destination the workspace hosts and renders itself. */
export function useExpoSceneMirrorsWorkspace(): boolean {
    const hosted = useDestinationInstanceKey() !== null;
    return useWorkspaceNavigationActive() && !hosted;
}

/** The Expo entry is only the URL sink when the workspace hosts its body. */
const selectWorkspacePresent = (value: WorkspaceNavigationContextValue | null) => value !== null;
const selectWorkspaceOwnsRoute = (value: WorkspaceNavigationContextValue | null) => value?.ownsRoute;

export function WorkspaceRouteEntry(props: Readonly<{ Body: React.ComponentType; mirror?: React.ReactNode; loadingFallback?: React.ReactNode }>) {
    // Only these three facts: a tab, title or route-param write (a Store keystroke) does not reach this entry.
    const workspacePresent = useOptionalWorkspaceNavigation(selectWorkspacePresent);
    const workspaceOwnsRoute = useOptionalWorkspaceNavigation(selectWorkspaceOwnsRoute);
    const workspaceActive = useWorkspaceNavigationActive();
    const hosted = useDestinationInstanceKey() !== null;
    const mirrorsWorkspace = useExpoSceneMirrorsWorkspace();
    const pathname = usePathname();
    const params = useLocalSearchParams();
    const ownsHref = React.useContext(WorkspaceRouteHostingContext);
    // Expo may commit this scene before its browser-history mirror. Consult the
    // workspace owner's route admission, not its preceding active-URL projection.
    const ownsRoute = ownsHref ? ownsHref(workspaceRouteHref(pathname, params)) : workspaceOwnsRoute;
    if (!hosted && ownsRoute && !workspaceActive) {
        // A temporary Expo body would lose edits when hydration admits the retained host.
        // Layout mirrors must stay mounted: Expo still owns their URL serialization.
        return <>{props.mirror ?? props.loadingFallback ?? <DestinationBodyLoading testID="workspace-route-hydrating" holdLaunchCurtain={false} />}</>;
    }
    // Keep the mirror in its pending position: inserting title metadata before
    // it remounts nested Expo navigators and loses their parsed child route.
    // The workspace owns the visible title. Publishing each edit into Expo's hidden
    // scenes adds synchronous navigator layout updates to every title keystroke.
    if (mirrorsWorkspace) return <>{props.mirror}<ExpoStack.Screen options={WORKSPACE_MIRROR_SCREEN_OPTIONS} /></>;
    const body = !hosted && workspacePresent && Platform.OS !== 'web'
        ? <NativeWorkspaceRouteTitle><props.Body /></NativeWorkspaceRouteTitle> : <props.Body />;
    return hosted ? body : <ExpoWorkspaceRouteFocus>{body}</ExpoWorkspaceRouteFocus>;
}

/** A real Expo scene owns focus when no retained workspace destination hosts it. */
function ExpoWorkspaceRouteFocus(props: React.PropsWithChildren) {
    const focused = useOptionalScreenIsFocused();
    return <PluginSurfaceFocusEligibilityProvider active={focused} currentUiContextActive={focused}>
        {props.children}
    </PluginSurfaceFocusEligibilityProvider>;
}

/** Expo's local module/params remain this scene's identity after the global URL moves elsewhere. */
function NativeWorkspaceRouteTitle(props: React.PropsWithChildren) {
    const workspace = useOptionalWorkspaceNavigation();
    const focused = useOptionalScreenIsFocused();
    const node = useRouteNode();
    // A stack-owned retained body (a phone's earlier Session) names its own destination, not the screen's current one.
    const params = useDestinationParams();
    const rootOptions = useRootStackRouteOptions();
    const nativeShowsTitle = useNavigationTitleChromeShowsTitle();
    const nativeShowsBack = useNavigationChromeShowsBack();
    const routeKey = React.useMemo(() => Object.entries(workspaceRouteFiles).find(([, contextKey]) => contextKey === node?.contextKey)?.[0], [node?.contextKey]);
    const headerShown = resolveRootStackRouteOptions(rootOptions, node?.contextKey)?.headerShown !== false;
    // The registered Expo module inventory validates this SDK route pattern;
    // generated Href literals cannot represent the inventory's dynamic keys.
    const href = routeKey !== undefined ? resolveHref({ pathname: `/${routeKey}`, params } as Href) : null;
    const destination = href ? workspace?.findOpenHref?.(href) : null;
    const catalog = workspace?.phone?.catalog;
    const target = React.useMemo(() => href && catalog ? resolveDestinationRefFromHref(catalog, href) : null, [catalog, href]);
    const state = workspace?.state;
    const activeTab = focused && state ? state.tabs[state.groups[state.focusedGroupId].activeTabId] : null;
    const lastTabId = React.useRef<string | null>(null);
    if (target && activeTab && sameDestinationRef(activeTab.target, target)) lastTabId.current = activeTab.id;
    const ownedTab = lastTabId.current === null ? null : state?.tabs[lastTabId.current];
    const tab = target && ownedTab && sameDestinationRef(ownedTab.target, target) ? ownedTab : null;
    const navigation = tab ? workspace?.navigationForTab(tab.id) : undefined;
    const nativeIdentity = React.useMemo(() => tab ? { tabId: tab.id, navigation, focused } : null,
        [focused, navigation, tab]);
    const titledTab = tab ?? (destination ? state?.tabs[destination.tabId] : null);
    // Keep this nonvisual boundary mounted before/after phone readiness; only
    // its publication identity changes, never the native editable body.
    // The native stack header is this page's pane header: the page's primary scroller shades its lower
    // edge exactly as a pane header's, so content never slides under the header's controls bare. The
    // shade is a trailing sibling, so the body stays the screen's first view (iOS finds its scroller there).
    return <NavigationTitleChromeProvider showsTitle={nativeShowsTitle && headerShown} showsBack={nativeShowsBack && headerShown}
        pageTopOpen={nativeShowsTitle && !headerShown}>
        <PaneHeaderScrollScope passThrough={!headerShown}>
            <DestinationTitlePublication instance={titledTab ? { tabId: titledTab.id, ref: titledTab.target } : null}>
                <NativeDestinationIdentityContext.Provider value={nativeIdentity}>{props.children}</NativeDestinationIdentityContext.Provider>
            </DestinationTitlePublication>
            {headerShown ? <View pointerEvents="none" style={NATIVE_HEADER_SHADE_ANCHOR}><PaneHeaderShade /></View> : null}
        </PaneHeaderScrollScope>
    </NavigationTitleChromeProvider>;
}

/** The native header's lower edge is the top of the screen's content: the shade hangs from a zero-height line there. */
const NATIVE_HEADER_SHADE_ANCHOR = { position: 'absolute', top: 0, left: 0, right: 0, height: 0 } as const;
