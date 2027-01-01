import { Platform } from 'react-native';
import { useCurrentRouteParamsSelector, useCurrentRoutePathnameSelector } from './currentRouteLocation';
import { useAuth } from '@/auth/context/AuthContext';
import { useIsTablet } from '@/utils/platform/responsive';
import { resolveDesktopWindowContext } from '@/desktop/window/isDesktopAuxiliaryWindowContext';
import { isTerminalConnectWebPathname } from '@/utils/path/terminalConnectUrl';
import { isPublicRouteForUnauthenticated, readProtectedSignInDestinationParam } from '@/auth/routing/authRouting';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useActiveServerAccountScopeLifetime, useIsDataReady, useStorage } from '@/sync/domains/state/storage';
import { selectHomeAdmission } from '@/sync/runtime/connectivity/homeAdmissionReadiness';
import { matchWorkspaceDestinationRoute } from './workspaceRoutes';
import { isLinkQuestionRoute } from './workspacePageOverlayRoutes';

/** The same shell eligibility owns both navigation and responsive chrome. */
export function useWorkspaceShellEnabled(): boolean {
    return useWorkspacePresentation() === 'shell';
}

/**
 * Where the workspace owner runs: the desktop/tablet shell (it owns navigation), a phone (it owns
 * the open-tab set while the phone's stack keeps navigation), or nowhere (signed out, the activity
 * overlay, this device's Homes page while its Home didn't open). Standalone authenticated public web pages retain only route entry, so their explicit
 * destination goes through the workspace before its chrome appears. A link's question is such a page only until its
 * Home is ready; from then on it stands over that Home. While that Home's Account is replaced or refreshed, which a
 * sign-in on the page itself does, it is a page of its own again, so the page and its running arrival stay mounted.
 */
function selectWebWorkspaceBypass(pathname: string): boolean {
    return selectWebPublicPage(pathname) && !matchWorkspaceDestinationRoute(pathname);
}

/** Every public page but the welcome, including this device's Homes, which the workspace hosts once its Home opens. */
function selectWebPublicPage(pathname: string): boolean {
    if (Platform.OS !== 'web') return false;
    if (isTerminalConnectWebPathname(pathname)) return true;
    const normalized = pathname.split('/').filter(Boolean);
    if (normalized.length === 0 || normalized[0] === 'index') return false;
    return isPublicRouteForUnauthenticated(normalized);
}

function selectLinkQuestion(pathname: string): boolean {
    return isLinkQuestionRoute({ pathname, platformOs: Platform.OS });
}

function hasProtectedSignInDestination(params: Parameters<typeof readProtectedSignInDestinationParam>[0]): boolean {
    return Boolean(readProtectedSignInDestinationParam(params));
}

function selectSignInWorkspaceBypass(pathname: string): boolean {
    // The root gate must finish applying the sign-in destination before the workspace can restore.
    return pathname === '/' || selectWebWorkspaceBypass(pathname);
}

export function useWorkspacePresentation(): 'shell' | 'destination' | 'phone' | 'entry' | null {
    const auth = useAuth();
    // Subscribe only to the entry decisions so authenticated navigations across workspace
    // routes never re-render the root sidebar navigator or shell wrapper.
    const returningToDestination = useCurrentRouteParamsSelector(hasProtectedSignInDestination);
    const bypass = useCurrentRoutePathnameSelector(returningToDestination ? selectSignInWorkspaceBypass : selectWebWorkspaceBypass);
    const publicPage = useCurrentRoutePathnameSelector(selectWebPublicPage);
    const linkQuestion = useCurrentRoutePathnameSelector(selectLinkQuestion);
    const dataReady = useIsDataReady();
    const accountLifetime = useActiveServerAccountScopeLifetime();
    const requestedHome = useActiveServerSnapshot();
    // A Home that didn't open can't host this device's Homes page, where its connection is changed or it is removed.
    const homeDidNotOpen = useStorage(state => {
        const verdict = publicPage ? selectHomeAdmission(state.homeAdmission, requestedHome)?.verdict : undefined;
        return verdict !== undefined && 'retryable' in verdict;
    }, { homeAdmission: true });
    const isTablet = useIsTablet();
    const windowContext = resolveDesktopWindowContext();
    if (!auth.isAuthenticated || windowContext.role === 'presenter') return null;
    if (windowContext.role === 'secondary') return windowContext.chrome === 'destination' ? 'destination' : 'shell';
    if (bypass && !(linkQuestion && dataReady && accountLifetime?.isCurrent() && !homeDidNotOpen)) return 'entry';
    if (homeDidNotOpen) return null;
    return isTablet ? 'shell' : 'phone';
}
