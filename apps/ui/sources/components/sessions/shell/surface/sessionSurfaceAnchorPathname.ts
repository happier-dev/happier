import * as React from 'react';
import { Platform } from 'react-native';
import { useSetting } from '@/sync/domains/state/storage';
import { isWorkspacePageOverlayRoute } from '@/components/appShell/workspace/workspacePageOverlayRoutes';
import { ROOT_STACK_ANCHOR } from '@/components/navigation/root/rootStackAnchor';
import { UNIVERSAL_SEARCH_ROUTE } from '@/components/appShell/search/universalSearchRoutePresentation';

/**
 * Canonical owner of "which route is a surface anchored to".
 *
 * Overlay routes (the New Session modal, a link's question on the web, the external/direct browse sheets, the zen modals, native Search, and their sub-routes)
 * are presented *over* the current screen rather than replacing it: on web expo-router's modal stack
 * filters them out of the state handed to the stack view and renders them as a scaled drawer
 * overlay, so the previous screen stays mounted **and visible**; on native they are
 * `modal`/`containedModal` presentations that likewise leave the previous screen on screen.
 *
 * A surface that decides "am I the route being shown" from the raw pathname therefore deactivates
 * itself the moment an overlay opens — while the user can still see it. The anchor pathname is the
 * pathname of the route the user is actually looking at: the current pathname when it is a normal
 * route, otherwise the last non-overlay pathname observed. Surfaces key their visibility decisions
 * off the anchor, and their *interactivity* and URL ownership off the raw pathname (an overlay must
 * still block clicks on what is behind it, and it owns the address bar while it is open).
 */
const OVERLAY_ROUTE_PATHNAMES: readonly string[] = [
    '/external/browse',
    '/direct/browse',
    '/zen/new',
    '/zen/view',
    // Native Search is a `transparentModal` over the page it opened from (the web hands it to its modal).
    UNIVERSAL_SEARCH_ROUTE,
];

export function normalizeSurfaceRoutePathname(pathname: string | null | undefined): string {
    if (typeof pathname !== 'string') return '/';
    const withoutQuery = pathname.trim().split('?')[0] ?? '';
    const withoutHash = withoutQuery.split('#')[0] ?? '';
    const trimmed = withoutHash.replace(/\/+$/, '');
    return trimmed || '/';
}

type NewSessionMode = Parameters<typeof isWorkspacePageOverlayRoute>[0]['mode'];

export function isOverlaySurfaceRoutePathname(pathname: string | null | undefined, mode?: NewSessionMode): boolean {
    const routePathname = normalizeSurfaceRoutePathname(pathname);
    return isWorkspacePageOverlayRoute({ pathname: routePathname, mode, platformOs: Platform.OS }) || OVERLAY_ROUTE_PATHNAMES.some(
        (overlayPathname) => routePathname === overlayPathname || routePathname.startsWith(`${overlayPathname}/`),
    );
}

/**
 * Pure anchor resolution. Returns the raw (un-normalized) pathname so callers keep their own
 * route parsing; `previousAnchorPathname` is only consulted while an overlay route is open.
 */
export function resolveSurfaceRouteAnchor(
    pathname: string | null | undefined,
    previousAnchorPathname: string | null | undefined,
    mode?: NewSessionMode,
) {
    const currentPathname = typeof pathname === 'string' ? pathname : '/';
    const overlayRouteActive = isOverlaySurfaceRoutePathname(currentPathname, mode);
    const anchorPathname = overlayRouteActive ? previousAnchorPathname ?? ROOT_STACK_ANCHOR.pathname : currentPathname;
    return { anchorPathname, overlayRouteActive };
}

/**
 * Holds the last non-overlay pathname for the lifetime of the consuming surface.
 *
 * The ref is written during render, but only ever with the pathname of that same render and only
 * for non-overlay routes, so the write is idempotent and a discarded render cannot leave a value
 * the next render would not write itself.
 *
 * A surface that mounts while a directly linked overlay is already open uses the same Home anchor
 * that the root navigator inserts behind that overlay.
 */
export function useSurfaceRouteAnchor(pathname: string) {
    const mode = useSetting('newSessionPresentationModeV1');
    const anchorPathnameRef = React.useRef<string | null>(null);
    const anchor = resolveSurfaceRouteAnchor(pathname, anchorPathnameRef.current, mode);
    if (!anchor.overlayRouteActive) {
        anchorPathnameRef.current = anchor.anchorPathname;
    }
    return anchor;
}
