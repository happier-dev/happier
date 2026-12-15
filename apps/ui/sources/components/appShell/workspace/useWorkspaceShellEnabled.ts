import { Platform } from 'react-native';
import { useCurrentRouteParamsSelector, useCurrentRoutePathnameSelector } from './currentRouteLocation';
import { useAuth } from '@/auth/context/AuthContext';
import { useIsTablet } from '@/utils/platform/responsive';
import { resolveDesktopWindowContext } from '@/desktop/window/isDesktopAuxiliaryWindowContext';
import { isTerminalConnectWebPathname } from '@/utils/path/terminalConnectUrl';
import { isPublicRouteForUnauthenticated, readProtectedSignInDestinationParam } from '@/auth/routing/authRouting';
import { matchWorkspaceDestinationRoute } from './workspaceRoutes';

/** The same shell eligibility owns both navigation and responsive chrome. */
export function useWorkspaceShellEnabled(): boolean {
    return useWorkspacePresentation() === 'shell';
}

/**
 * Where the workspace owner runs: the desktop/tablet shell (it owns navigation), a phone (it owns
 * the open-tab set while the phone's stack keeps navigation), or nowhere (signed out, the activity
 * overlay). Standalone authenticated public web pages retain only route entry, so their explicit
 * destination goes through the workspace before its chrome appears.
 */
function selectWebWorkspaceBypass(pathname: string): boolean {
    if (Platform.OS !== 'web') return false;
    if (isTerminalConnectWebPathname(pathname)) return true;
    const normalized = pathname.split('/').filter(Boolean);
    if (normalized.length === 0 || normalized[0] === 'index') return false;
    return isPublicRouteForUnauthenticated(normalized) && !matchWorkspaceDestinationRoute(pathname);
}

function hasProtectedSignInDestination(params: Parameters<typeof readProtectedSignInDestinationParam>[0]): boolean {
    return Boolean(readProtectedSignInDestinationParam(params));
}

function selectWebSignInWorkspaceBypass(pathname: string): boolean {
    // The root gate must finish applying the sign-in destination before the workspace can restore.
    return (Platform.OS === 'web' && pathname === '/') || selectWebWorkspaceBypass(pathname);
}

export function useWorkspacePresentation(): 'shell' | 'destination' | 'phone' | 'entry' | null {
    const auth = useAuth();
    // Subscribe only to the web standalone-entry bypass boolean so authenticated navigations
    // across workspace routes never re-render the root sidebar navigator or shell wrapper.
    const returningToDestination = useCurrentRouteParamsSelector(hasProtectedSignInDestination);
    const bypass = useCurrentRoutePathnameSelector(returningToDestination ? selectWebSignInWorkspaceBypass : selectWebWorkspaceBypass);
    const isTablet = useIsTablet();
    const windowContext = resolveDesktopWindowContext();
    if (!auth.isAuthenticated || windowContext.role === 'presenter') return null;
    if (windowContext.role === 'secondary') return windowContext.chrome === 'destination' ? 'destination' : 'shell';
    if (bypass) return 'entry';
    return isTablet ? 'shell' : 'phone';
}
