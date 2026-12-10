import * as React from 'react';
import { Platform } from 'react-native';

import { useAuth } from '@/auth/context/AuthContext';
import { usePresentedDetailNavigationChrome } from '@/components/appShell/rightSidebar/usePresentedDetailNavigation';
import { useGlobalSearchParams, usePathname } from '@/components/appShell/workspace/destinationRoute';
import { useWorkspaceNavigationActive } from '@/components/appShell/workspace/WorkspaceNavigationContext';
import { parseSessionPaneUrlState } from '@/components/sessions/panes/url/sessionPaneUrlState';
import { useSurfaceAnchorPathname } from '@/components/sessions/shell/surface/sessionSurfaceAnchorPathname';
import { isMobileWorkspaceCockpitEnabled } from '@/components/workspaceCockpit/mobileWorkspaceExperience';
import { useSessionCockpitBottomChromeHeightSetter } from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';
import { useSetting } from '@/sync/domains/state/storage';
import { useDeviceType } from '@/utils/platform/responsive';

import { useCockpitTabBarHeight } from './bars/cockpitTabBarHeight';
import type { MobileBottomChromeSite } from './MobileBottomChromePortal';
import { usePageBarFoldsChrome } from './pageBarChromeFold';
import { resolveMobileBottomChromeModel } from './resolveMobileBottomChromeModel';

type PortalComponent = React.ComponentType<Readonly<{ site: MobileBottomChromeSite }>>;

let cachedPortal: PortalComponent | null = null;

function normalizeRouteParam(value: string | string[] | undefined): string | null {
    if (typeof value === 'string') {
        const trimmed = value.trim();
        return trimmed.length > 0 ? trimmed : null;
    }
    if (Array.isArray(value)) {
        return normalizeRouteParam(value[0]);
    }
    return null;
}

/**
 * Publishes the canonical phone bottom-chrome height reservation synchronously on frame 1
 * while the full `MobileBottomChromePortal` chunk loads asynchronously on web.
 */
function ShellBottomChromePreloadReservation(): null {
    const auth = useAuth();
    const deviceType = useDeviceType();
    const pathname = usePathname();
    const anchorPathname = useSurfaceAnchorPathname(pathname);
    const params = useGlobalSearchParams<Record<string, string | string[]>>();
    const mobileWorkspaceExperience = useSetting('mobileWorkspaceExperienceV1');
    const detailNavigation = usePresentedDetailNavigationChrome();
    const pageBarFolds = usePageBarFoldsChrome();
    const setBottomChromeHeight = useSessionCockpitBottomChromeHeightSetter();
    const knownBarHeight = useCockpitTabBarHeight();
    const explicitMobileSurfaceHint = normalizeRouteParam(params.mobileSurface);
    const paneUrlState = React.useMemo(() => parseSessionPaneUrlState(params), [params]);
    const model = resolveMobileBottomChromeModel({
        isAuthenticated: auth.isAuthenticated,
        pathname: anchorPathname,
        mobileWorkspaceExperience,
        mountedDetail: detailNavigation
            ? { pageKind: detailNavigation.pageKind, identity: detailNavigation.identity, activeId: detailNavigation.activeId }
            : null,
        rootHostedDetail: detailNavigation?.rootHosted,
        explicitMobileSurfaceHint,
        sessionDetailsKind: paneUrlState?.details?.kind ?? null,
    });
    const willRenderBar = deviceType === 'phone'
        && !pageBarFolds
        && (
            model.kind === 'mainAppTabs'
            || ((model.kind === 'detail' || model.kind === 'detailPending')
                && isMobileWorkspaceCockpitEnabled({ deviceType, mobileWorkspaceExperience }))
        );
    const reservedBarHeight = willRenderBar ? knownBarHeight : 0;

    React.useLayoutEffect(() => {
        setBottomChromeHeight(reservedBarHeight);
    }, [reservedBarHeight, setBottomChromeHeight]);

    return null;
}

/**
 * Keeps `MobileBottomChromePortal` and its tab-bar/voice subgraph detached from `SidebarNavigator`'s
 * static cold-boot preload graph while preserving synchronous frame-1 reservation on narrow web restores.
 */
export const DeferredMobileBottomChromeShellPortal = React.memo(function DeferredMobileBottomChromeShellPortal(props: Readonly<{
    showSidebar: boolean;
}>): React.ReactElement | null {
    const shellHolds = useWorkspaceNavigationActive() && Platform.OS === 'web';
    const [Loaded, setLoaded] = React.useState<PortalComponent | null>(() => (shellHolds ? cachedPortal : null));

    React.useEffect(() => {
        if (!shellHolds) return;
        if (Loaded !== null) return;
        if (cachedPortal !== null) {
            setLoaded(() => cachedPortal);
            return;
        }
        let mounted = true;
        void import('./MobileBottomChromePortal').then(
            (module) => {
                cachedPortal = module.MobileBottomChromePortal;
                if (mounted) setLoaded(() => module.MobileBottomChromePortal);
            },
            () => {
                // Leave cache unset on failure so a subsequent mount can retry.
            },
        );
        return () => {
            mounted = false;
        };
    }, [Loaded, shellHolds]);

    if (!shellHolds) return null;
    if (Loaded !== null) return <Loaded site="shell" />;
    return props.showSidebar ? null : <ShellBottomChromePreloadReservation />;
});
