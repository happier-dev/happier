import * as React from 'react';
import { Platform, Text as RNText, View } from 'react-native';
import { useCurrentRouteParamsSelector, useCurrentRoutePathname } from '@/components/appShell/workspace/currentRouteLocation';
import { useAuth } from '@/auth/context/AuthContext';
import { useWebInitialRouteReconcile } from '@/hooks/ui/useWebInitialRouteReconcile';
import { resolveDesktopWindowContext } from '@/desktop/window/isDesktopAuxiliaryWindowContext';
import { desktopHostKind, invokeDesktopHost, isDesktopHost } from '@/utils/platform/desktopHost';
import { redactPublicShareCapabilityUrl } from '@happier-dev/protocol/crypto/publicShareCapabilityUrl';
import { matchWorkspaceDestinationRoute, workspacePluginAppPageRouteKey } from '@/components/appShell/workspace/workspaceRoutes';
import { skipWebThemePreferenceTransition } from '@/components/settings/appearance/themePreferenceTransition';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';

type PrimaryNotificationAndDeepLinkProps = Readonly<{
    isAuthenticated: boolean;
    refreshAuth: () => Promise<void>;
    enableDesktopDeepLinks: boolean;
}>;

/**
 * Loads notification-response routing & Tauri desktop deep links asynchronously so plain browser
 * web cold boot (`J1`) never preloads desktop/native notification modules or `triage-protocol/ci/v1`.
 */
const LazyPrimaryNotificationAndDeepLinkEffects = retryableLazy<PrimaryNotificationAndDeepLinkProps>(async () => {
    const [
        { installDesktopDeepLinks },
        { useNotificationResponseRouting },
        { usePluginPageExplicitNavigation },
    ] = await Promise.all([
        import('@/desktop/deepLinks/installDesktopDeepLinks'),
        import('@/activity/notifications/runtime/useNotificationResponseRouting'),
        import('@/components/plugins/pages/pluginPageNavigation'),
    ]);
    return {
        default: function PrimaryNotificationAndDeepLinkEffects(props: PrimaryNotificationAndDeepLinkProps): null {
            const navigateExplicit = usePluginPageExplicitNavigation();
            React.useEffect(() => {
                if (props.enableDesktopDeepLinks) {
                    return installDesktopDeepLinks(navigateExplicit);
                }
            }, [navigateExplicit, props.enableDesktopDeepLinks]);
            useNotificationResponseRouting({
                enabled: props.isAuthenticated,
                refreshAuth: props.refreshAuth,
            });
            return null;
        },
    };
});

/**
 * Web counterpart of `RootLayoutNavigationEffects.tsx`: keeps `desktop_set_window_mode`,
 * initial web route reconciliation, and theme-transition suppression synchronous while keeping
 * Tauri deep links, native/desktop notification routing, and plugin theme try-on off browser cold boot.
 */
export function RootLayoutNavigationEffects(): React.ReactElement | null {
    const context = resolveDesktopWindowContext();
    if (context.role === 'presenter') return null;
    return <>
        {context.role === 'primary' ? <PrimaryRootLayoutNavigationEffects /> : null}
        <LocalRootLayoutNavigationEffects />
    </>;
}

function PrimaryRootLayoutNavigationEffects(): React.ReactElement | null {
    const auth = useAuth();
    const isDesktopShell = isDesktopHost();
    const isTauriDesktop = isDesktopShell && desktopHostKind() === 'tauri';
    const enableDesktopDeepLinks = Platform.OS === 'web' && desktopHostKind() === 'tauri';
    const needsNotificationOrDeepLinkRuntime = Platform.OS !== 'web' || isTauriDesktop || enableDesktopDeepLinks;

    React.useEffect(() => {
        if (!isDesktopShell) return;
        void invokeDesktopHost('desktop_set_window_mode', { mode: 'main' });
    }, [isDesktopShell]);

    if (!needsNotificationOrDeepLinkRuntime) return null;
    return (
        <React.Suspense fallback={null}>
            <LazyPrimaryNotificationAndDeepLinkEffects
                isAuthenticated={auth.isAuthenticated}
                refreshAuth={auth.refreshFromActiveServer}
                enableDesktopDeepLinks={enableDesktopDeepLinks}
            />
        </React.Suspense>
    );
}

const selectRouteServerId = (params: Readonly<Record<string, string | string[] | undefined>>) => params.serverId;

function LocalRootLayoutNavigationEffects(): React.ReactElement | null {
    const pathname = useCurrentRoutePathname();
    React.useLayoutEffect(() => {
        if (Platform.OS === 'web') return skipWebThemePreferenceTransition;
    }, [pathname]);
    const routerServerId = useCurrentRouteParamsSelector(selectRouteServerId);
    const debugRouterEnabled = process.env.EXPO_PUBLIC_DEBUG === '1';
    const route = matchWorkspaceDestinationRoute(pathname);
    const inStore = route !== null && (route.routeKey === 'plugins' || route.routeKey.startsWith('plugins/'))
        && workspacePluginAppPageRouteKey(route.routeKey) === null;
    const wasInStore = React.useRef(inStore);
    React.useEffect(() => {
        if (wasInStore.current && !inStore) {
            void import('@/theme/profiles/themeTryOnRuntime').then((module) => {
                module.getThemeTryOnOwner().leaveStore();
            });
        }
        wasInStore.current = inStore;
    }, [inStore]);

    useWebInitialRouteReconcile({ routerPathname: pathname, routerServerId });

    if (debugRouterEnabled && Platform.OS === 'web') {
        return (
            <View
                testID="debug-router-pathname"
                // A QA probe, not content: never announced, and never carrying a capability link's bearer.
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
                aria-hidden
                style={{ position: 'absolute', top: 0, left: 0, width: 1, height: 1, overflow: 'hidden', opacity: 0, pointerEvents: 'none' }}
            >
                <RNText>{redactPublicShareCapabilityUrl(pathname)}</RNText>
            </View>
        );
    }
    return null;
}
