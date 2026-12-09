import 'react-native-quick-base64';
import '../theme.css';
import * as React from 'react';
import * as SplashScreen from 'expo-splash-screen';
import { hideAppSplash } from '@/boot/hideAppSplash';
import { loadAsync as loadExpoFontsAsync } from 'expo-font';
import { loadBundledFontAssets } from '@/constants/bundledFonts';
import { FontAwesome, Ionicons } from '@expo/vector-icons';
import { Slot, Stack } from 'expo-router';
import { useCurrentRoutePathname, useCurrentRoutePathnameSelector, useCurrentRouteSegments } from '@/components/appShell/workspace/currentRouteLocation';
import { ctx } from 'expo-router/_ctx';
import { registerWorkspaceRouteContext } from '@/components/appShell/workspace/workspaceRouteContext';
import { preloadWorkspaceDestinationBody } from '@/components/appShell/workspace/WorkspaceDestinationBody';
import {
    PUSH_NOTIFICATION_BUNDLED_SOUND_FILES, PUSH_NOTIFICATION_ANDROID_CHANNEL_IDS, resolveAndroidNotificationSoundName, } from '@happier-dev/protocol/push/pushNotificationActions';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { isWelcomeRoute } from '@/auth/routing/authRouting';
import { AuthProvider, InjectedAuthProvider, ConcurrentSessionCacheRuntime, useAuth } from '@/auth/context/AuthContext';
import { WebServerOverrideGate } from '@/components/navigation/root/RootLayoutRedirectGate';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { initialWindowMetrics, SafeAreaProvider } from 'react-native-safe-area-context';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SidebarNavigator } from '@/components/navigation/shell/SidebarNavigator';
import { HorizontalSafeAreaRoot } from '@/components/navigation/safeArea/HorizontalSafeArea';
import { StepMotionStage } from '@/components/ui/motion/stepMotion/StepMotionStage';
import { WindowFoldMetricsProvider } from '@/utils/platform/useWindowFoldMetrics';
import { View, Platform, type LayoutChangeEvent } from 'react-native';
import { AppPaneModalProvider } from '@/components/appShell/providers/AppPaneModalProvider';
import { ModalProvider } from '@/modal/ModalProvider';
import { CurrentUiContextProvider } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import { PostHogProvider } from 'posthog-react-native';
import { tracking } from '@/track/tracking';
import { restoreConnectionToActiveServer } from '@/sync/runtime/orchestration/connectionManager';
import { storage } from '@/sync/domains/state/storage';
import {
    clearSessionSurfaceVisibilityForNonSessionRoute,
    isSessionSurfaceVisible,
} from '@/sync/domains/session/sessionSurfaceVisibility';
import { InboxWorkSourcesBoundary } from '@/hooks/inbox/InboxWorkSourcesBoundary';
import { NotificationsSettingsV1Schema } from '@happier-dev/protocol/account/settings/accountSettings';
import { useTrackScreens } from '@/track/useTrackScreens';
import { RealtimeProvider } from '@/realtime/RealtimeProvider';
import { ActivityPersonalSessionMembershipProvider } from '@/activity/source/activityPersonalSessionMembership';
import { VoiceEnergyAppProvider } from '@/components/voice/light/VoiceEnergyAppProvider';
import { BotsRosterRuntimeProvider } from '@/components/sessions/bots/BotsRosterRuntime';
import { CommandPaletteProvider } from '@/components/appShell/commandPalette/CommandPaletteProvider';
import { NewSessionShellHostProvider } from '@/components/sessions/new/navigation/newSessionEntry';
import { SideChatHost } from '@/components/sessions/sideChat/SideChatHost';
import { WorkspaceAppShellProvider } from '@/components/appShell/workspace/WorkspaceAppShellProvider';
import { AuthenticatedTeamSetupPlanProvider } from '@/components/teams/setup/TeamSetupPlanProvider';
import { useDestinationRouter } from '@/components/appShell/workspace/DestinationInstanceHost';
import { useWorkspaceNavigationActive } from '@/components/appShell/workspace/WorkspaceNavigationContext';
import { BrowserPresentationRetentionProvider } from '@/components/browser/surfaces/browserPresentationRetention';
import { SessionCockpitChromeRegistryProvider } from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';
import { StatusBarProvider } from '@/components/ui/layout/StatusBarProvider';
import { UpdatesSummaryProvider } from '@/updates/updatesSummaryContext';
import { useChromeSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';
// import * as SystemUI from 'expo-system-ui';
import { monkeyPatchConsoleForRemoteLoggingForFasterAiAutoDebuggingOnlyInLocalBuilds } from '@/utils/system/remoteLogger';
import { readAiAutoDebugRemoteLoggingEnabled } from '@/utils/system/aiAutoDebuggingEnv';
import { installBugReportConsoleCapture } from '@/utils/system/bugReportLogBuffer';
import { configureBugReportUserActionTrail } from '@/utils/system/bugReportActionTrail';
import { AsyncLock } from '@/utils/system/lock';
import { useWebUiFontScale } from '@/components/ui/text/useWebUiFontScale';
import { GlassMaterialRuntime } from '@/components/ui/glass/GlassMaterialRuntime';
import { ThemeProfileRuntimeSync } from '@/theme/ThemeProfileRuntimeSync';
import { useWebRootCanvasPresentation } from '@/theme/useWebRootCanvasPresentation';
import { GlassNavigationThemeProvider } from '@/components/ui/glass/GlassNavigationThemeProvider';
import { captureExceptionIfEnabled, initializeSentryOnce, wrapWithSentryIfEnabled } from '@/utils/system/sentry';
import { t } from '@/text';
import { preloadTranslations } from '@/text/i18n';
import { AppBlockingScreen, AppCrashRecoveryBoundary } from '@/components/appShell/AppCrashRecoveryBoundary';
import { BrowserRecordDatabaseOpenError } from '@/sync/domains/state/browserRecordStorage';
import { WebCryptoStartupGate } from '@/components/web/WebCryptoStartupGate';
import { consumeRestartBugReportIntent } from '@/utils/system/restartBugReportIntent';
import { getCurrentReactOwnerHint, getUnexpectedPrimitiveViewChildInfo } from '@/utils/system/debugUnexpectedTextNodeCapture';
import { resolveBootCredentials } from '@/boot/resolveBootCredentials';
import { runAppBootSequence, reportDesktopAppBootPhase, type AppBootPhase, type AppBootReadyState } from '@/boot/runAppBootSequence';
import { AppBootPendingSurface } from '@/boot/AppBootPendingSurface';
import { AppLaunchState, LaunchCurtain } from '@/components/appShell/workspace/AppLaunchState';
import { finishLaunchCurtain, useLaunchCurtainHold, useLaunchDestinationBodyMounted, useLaunchUsable } from '@/boot/launchCurtain';
import { prepareSessionDraftPersistenceStorage } from '@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage';
import { prepareWarmCacheStorage } from '@/sync/domains/state/warmCachePersistence';
import { installTauriMcpBridgeOnce } from '@/desktop/mcp/maybeInstallTauriMcpBridge';
import { MainAppTabStateProvider } from '@/components/navigation/mobile/chrome/MainAppTabStateProvider';
import { isTerminalConnectWebPathname } from '@/utils/path/terminalConnectUrl';
import { HOME_RECOVERY_ROUTE } from '@/components/settings/server/navigation/serverSettingsRouteParams';
import { desktopHostKind, getDesktopHostWindowLabel, isDesktopHost } from '@/utils/platform/desktopHost';
import { installTauriExternalLinkClicks } from '@/utils/url/installTauriExternalLinkClicks';
import { useIsTablet } from '@/utils/platform/responsive';
import { resolveAppShellChromeHost } from '@/components/appShell/resolveAppShellChromeHost';
import { resolveDesktopWindowContext } from '@/desktop/window/isDesktopAuxiliaryWindowContext';
import { readBrowserAppWindowRecord, resolveDesktopAppWindowBootCredentials, runDesktopAppWindowBootSequence } from '@/desktop/window/appWindowBoot';
import { ThemePreferenceTransitionHost } from '@/components/settings/appearance/ThemePreferenceTransitionHost';
import { DesktopMainContentDragSurface } from '@/components/navigation/desktopWindowChrome/DesktopMainContentDragSurface';
import { resolveFirstOpen } from '@/components/onboarding/firstOpen/resolveFirstOpen';
import { useFirstOpenBoot } from '@/components/onboarding/firstOpen/useFirstOpenBoot';
import { readWebRuntimeFirstOpenCandidate } from '@/sync/runtime/webRuntimeConfig';
import { loadExpoNotifications, type ExpoNotificationsModule } from '@/utils/platform/loadExpoNotifications';
import { ensureAndroidBundledNotificationChannel } from '@/activity/notifications/channels/ensureAndroidBundledNotificationChannel';
import { resolveHappierNotificationSoundId } from '@happier-dev/protocol/account/settings/attentionDeliveryPolicy';
import { installWebFontFaces } from '@/platform/installWebFontFaces';
import { AppPresentationPlatformProvider } from '@/components/ui/presentation/AppPresentationPlatformProvider';
import { CompanionNoDragRegionProvider } from '@/components/companion/interaction/CompanionNoDragRegion';
import { isPersonalHomeBootstrapRuntimeHost } from '@/utils/platform/personalHomeBootstrapHost';
import { isEmbedWindowContext } from '@/embed/isEmbedWindowContext';

/**
 * Loads non-first-paint root layout subtrees asynchronously on demand so Metro does not emit
 * their transitive chunks as eager `<link rel="preload">` scripts on cold boot (`J1`).
 */
function createDeferredLayoutMount<TProps extends Record<string, unknown> = Record<string, never>>(
    load: () => Promise<React.ComponentType<TProps>>,
) {
    let cached: React.ComponentType<TProps> | null = null;
    let pending: Promise<React.ComponentType<TProps>> | null = null;
    const ensureLoaded = (): Promise<React.ComponentType<TProps>> => {
        if (cached) return Promise.resolve(cached);
        if (!pending) {
            pending = load()
                .then((Component) => {
                    cached = Component;
                    return Component;
                })
                .catch((error) => {
                    pending = null;
                    throw error;
                });
        }
        return pending;
    };
    return React.memo(function DeferredLayoutMount(props: TProps) {
        const [Loaded, setLoaded] = React.useState<React.ComponentType<TProps> | null>(() => cached);
        React.useEffect(() => {
            if (Loaded !== null) return;
            let mounted = true;
            void ensureLoaded().then((Component) => {
                if (mounted) setLoaded(() => Component);
            });
            return () => {
                mounted = false;
            };
        }, [Loaded]);
        return Loaded ? <Loaded {...props} /> : null;
    });
}

const DeferredPersonalHomeBootstrapRuntimeMount = createDeferredLayoutMount<Readonly<{ children: React.ReactNode }>>(
    () => import('@/components/personalHome/bootstrap/usePersonalHomeBootstrapRuntime').then((module) => module.PersonalHomeBootstrapRuntimeMount),
);
const DeferredNewSessionDockedRuntime = createDeferredLayoutMount(
    () => import('@/components/sessions/new/components/NewSessionDockedHost').then((module) => module.NewSessionDockedRuntime),
);
const DeferredThemeTryBarHost = createDeferredLayoutMount(
    () => import('@/theme/ThemeTryBarHost').then((module) => module.ThemeTryBarHost),
);
const DeferredFaviconPermissionIndicator = createDeferredLayoutMount(
    () => import('@/components/web/FaviconPermissionIndicator').then((module) => module.FaviconPermissionIndicator),
);
const DeferredSettingsAnalyticsRuntime = createDeferredLayoutMount(
    () => import('@/track/settingsAnalytics/SettingsAnalyticsRuntime').then((module) => module.SettingsAnalyticsRuntime),
);
const DeferredCurrentUiContextActionHost = createDeferredLayoutMount(
    () => import('@/components/appShell/currentUiContext/currentUiContextVoiceToolPort').then((module) => module.CurrentUiContextActionHost),
);
const DeferredOrganizationPolicyDiagnostic = createDeferredLayoutMount(
    () => import('@/components/organizationPolicy/OrganizationPolicyFieldNotice').then((module) => module.OrganizationPolicyDiagnostic),
);
const DeferredEmbedAppShell = createDeferredLayoutMount(async () => {
    const [{ EmbedSessionRuntimeProvider }, { EmbedBridgeRuntime }] = await Promise.all([
        import('@/embed/runtime/EmbedSessionRuntimeProvider'),
        import('@/embed/bridge/EmbedBridgeRuntime'),
    ]);
    return function EmbedAppShell(): React.ReactElement {
        return (
            <EmbedSessionRuntimeProvider>
                <EmbedBridgeRuntime />
                <Slot />
            </EmbedSessionRuntimeProvider>
        );
    };
});
const DeferredDesktopFallbackShellChrome = createDeferredLayoutMount<Readonly<{
    chromeSafeArea: Readonly<{ top: number; left: number }>;
}>>(async () => {
    const [
        { DesktopShellUpdateIndicatorHost },
        { DesktopShellWindowControlsHost },
        { useResolvedDesktopWindowControls },
        { UpdatesEntry },
    ] = await Promise.all([
        import('@/components/navigation/shell/desktopChrome/DesktopShellUpdateIndicatorHost'),
        import('@/components/navigation/shell/desktopChrome/DesktopShellWindowControlsHost'),
        import('@/components/navigation/shell/desktopChrome/useResolvedDesktopWindowControls'),
        import('@/components/updates/UpdatesPopoverButton'),
    ]);
    return function DesktopFallbackShellChromeLoaded(props: Readonly<{
        chromeSafeArea: Readonly<{ top: number; left: number }>;
    }>): React.ReactElement {
        const resolvedDesktopWindowControls = useResolvedDesktopWindowControls({
            variant: 'expanded',
        });
        return (
            <View
                pointerEvents="box-none"
                style={{
                    position: 'absolute',
                    top: props.chromeSafeArea.top + 12,
                    left: props.chromeSafeArea.left + 16,
                    zIndex: 10,
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 10,
                }}
                testID="desktop-narrow-shell-chrome"
            >
                <DesktopShellWindowControlsHost>
                    {resolvedDesktopWindowControls}
                </DesktopShellWindowControlsHost>
                <DesktopShellUpdateIndicatorHost>
                    <UpdatesEntry variant="pill" testID="root-shell-updates-pill" />
                </DesktopShellUpdateIndicatorHost>
            </View>
        );
    };
});

const embedWindowContext = isEmbedWindowContext();
const desktopWindowContext = resolveDesktopWindowContext();
const nativeSecondaryWindow = desktopWindowContext.role === 'secondary' && isDesktopHost();
const browserAppWindow = desktopWindowContext.role === 'secondary' && !nativeSecondaryWindow ? readBrowserAppWindowRecord() : undefined;

// Expo evaluates this root before rendering any workspace route. Publishing
// its exact context here keeps optional workspace graphs free of the app tree
// and preserves Router's existing entry and React Fast Refresh boundary.
registerWorkspaceRouteContext(ctx);
// Web splits each page into its own chunk: start the addressed page's now, beside the layouts,
// rather than after the shell's first ready mount (native ships one bundle).
if (Platform.OS === 'web' && typeof window !== 'undefined' && !embedWindowContext) {
    preloadWorkspaceDestinationBody(window.location.pathname);
}

if (!embedWindowContext) {
    initializeSentryOnce();
    installTauriMcpBridgeOnce();
}

function shouldCaptureRnwUnexpectedTextNodeStacks(): boolean {
    // Dev-only diagnostics: enable via `?debugRnwTextNode=1` on web.
    // Keep this silent by default to avoid console noise.
    if (process.env.NODE_ENV === 'production') return false;
    if (Platform.OS !== 'web') return false;
    if (typeof window === 'undefined') return false;
    try {
        const current = new URL(window.location.href);
        const raw = (current.searchParams.get('debugRnwTextNode') ?? '').trim().toLowerCase();
        return raw === '1' || raw === 'true' || raw === 'yes' || raw === 'on';
    } catch {
        return false;
    }
}

function shouldCrashOnRnwUnexpectedTextNode(): boolean {
    // Dev-only diagnostics: enable via `?debugRnwTextNodeCrash=1` on web.
    if (process.env.NODE_ENV === 'production') return false;
    if (Platform.OS !== 'web') return false;
    if (typeof window === 'undefined') return false;
    try {
        const current = new URL(window.location.href);
        const raw = (current.searchParams.get('debugRnwTextNodeCrash') ?? '').trim().toLowerCase();
        return raw === '1' || raw === 'true' || raw === 'yes' || raw === 'on';
    } catch {
        return false;
    }
}

function installRnwUnexpectedTextNodeStackCaptureOnce() {
    if (typeof globalThis === 'undefined') return;
    const g = globalThis as any;
    if (g.__HAPPIER_RNW_TEXTNODE_STACK_CAPTURE_INSTALLED__) return;
    g.__HAPPIER_RNW_TEXTNODE_STACK_CAPTURE_INSTALLED__ = true;

    const original = console.error;
    const seen = new Set<string>();
    const crash = shouldCrashOnRnwUnexpectedTextNode();

    console.error = (...args: any[]) => {
        let handledUnexpectedTextNode = false;
        let crashMessage: string | null = null;
        try {
            const first = args[0];
            if (typeof first === 'string' && first.startsWith('Unexpected text node:')) {
                handledUnexpectedTextNode = true;
                // De-dupe per unique message to keep logs readable.
                if (!seen.has(first)) {
                    seen.add(first);
                    const ownerHint = getCurrentReactOwnerHint(React);
                    original(...args);
                    if (ownerHint) original('[debugRnwTextNode] owner:', ownerHint);
                    original('[debugRnwTextNode] stack:', new Error(first).stack);
                    if (crash) {
                        crashMessage = first;
                    }
                }
            }
        } catch {
            // ignore
        }
        if (crashMessage) {
            throw new Error(crashMessage);
        }
        if (handledUnexpectedTextNode) return;
        original(...args);
    };
}

function installReactCreateElementUnexpectedTextNodeCaptureOnce() {
    if (typeof globalThis === 'undefined') return;
    const g = globalThis as any;
    if (g.__HAPPIER_REACT_CREATE_ELEMENT_TEXTNODE_CAPTURE_INSTALLED__) return;
    g.__HAPPIER_REACT_CREATE_ELEMENT_TEXTNODE_CAPTURE_INSTALLED__ = true;

    const original = React.createElement;
    const seen = new Set<string>();
    let logged = 0;

    (React as any).createElement = (type: any, props: any, ...children: any[]) => {
        try {
            const rawChildren = children.length > 0 ? children : (props?.children ?? []);
            const flat = React.Children.toArray(rawChildren as any[]);
            const info = getUnexpectedPrimitiveViewChildInfo({
                type,
                props,
                flatChildren: flat,
            });
            if (info && !seen.has(info.signature) && logged < 10) {
                seen.add(info.signature);
                logged += 1;

                const ownerHint = getCurrentReactOwnerHint(React);
                console.error('[debugRnwTextNode] element created with primitive View child', {
                    ...info,
                    ownerHint,
                });
                console.error('[debugRnwTextNode] createElement stack:', new Error('primitive child').stack);
            }
        } catch {
            // ignore
        }
        return original(type, props, ...children);
    };
}

function installReactJsxRuntimeUnexpectedTextNodeCaptureOnce() {
    // React's automatic JSX runtime bypasses React.createElement, so patching createElement won't
    // catch problematic primitives passed into <View>. In dev-only debug mode, patch jsx/jsxs.
    if (typeof globalThis === 'undefined') return;
    const g = globalThis as any;
    if (g.__HAPPIER_REACT_JSX_RUNTIME_TEXTNODE_CAPTURE_INSTALLED__) return;
    g.__HAPPIER_REACT_JSX_RUNTIME_TEXTNODE_CAPTURE_INSTALLED__ = true;

    try {
        const seen = new Set<string>();

        const logIfBadChildren = (type: any, props: any) => {
            try {
                const flat = React.Children.toArray(props?.children ?? []);
                const info = getUnexpectedPrimitiveViewChildInfo({
                    type,
                    props,
                    flatChildren: flat,
                });
                if (info && !seen.has(info.signature)) {
                    seen.add(info.signature);

                    const ownerHint = getCurrentReactOwnerHint(React);
                    console.error('[debugRnwTextNode] jsx-runtime element created with primitive View child', {
                        ...info,
                        ownerHint,
                    });
                    console.error('[debugRnwTextNode] jsx-runtime stack:', new Error('primitive child').stack);
                }
            } catch {
                // ignore
            }
        };

        const wrapJsx = (fn: any) => (type: any, props: any, key: any) => {
            logIfBadChildren(type, props);
            return fn(type, props, key);
        };

        // In dev, React uses jsxDEV from react/jsx-dev-runtime.
        // Patch both modules to catch primitives passed into <View>.
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const runtime = require('react/jsx-runtime');
        if (runtime) {
            if (typeof runtime.jsx === 'function') runtime.jsx = wrapJsx(runtime.jsx);
            if (typeof runtime.jsxs === 'function') runtime.jsxs = wrapJsx(runtime.jsxs);
        }

        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const devRuntime = require('react/jsx-dev-runtime');
        if (devRuntime && typeof devRuntime.jsxDEV === 'function') {
            const original = devRuntime.jsxDEV;
            devRuntime.jsxDEV = (type: any, props: any, key: any, isStaticChildren: any, source: any, self: any) => {
                logIfBadChildren(type, props);
                return original(type, props, key, isStaticChildren, source, self);
            };
        }
    } catch {
        // ignore
    }
}

function installReactNativeViewRenderUnexpectedTextNodeCaptureOnce() {
    if (typeof globalThis === 'undefined') return;
    const g = globalThis as any;
    if (g.__HAPPIER_RNW_VIEW_RENDER_TEXTNODE_CAPTURE_INSTALLED__) return;
    g.__HAPPIER_RNW_VIEW_RENDER_TEXTNODE_CAPTURE_INSTALLED__ = true;

    try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const reactNative = require('react-native');
        const viewCandidate = reactNative?.View;
        if (!viewCandidate) return;

        const wrapRender = (original: any) => {
            const seen = new Set<string>();
            return function wrappedViewRender(this: unknown, props: Record<string, unknown>, ref: unknown) {
                try {
                    const flatChildren = React.Children.toArray((props as any)?.children ?? []);
                    const info = getUnexpectedPrimitiveViewChildInfo({
                        type: viewCandidate,
                        props,
                        flatChildren,
                    });
                    if (info && !seen.has(info.signature)) {
                        seen.add(info.signature);
                        console.error('[debugRnwTextNode] View render primitive child', {
                            ...info,
                            ownerHint: getCurrentReactOwnerHint(React),
                        });
                        console.error('[debugRnwTextNode] View render stack:', new Error('primitive child').stack);
                    }
                } catch {
                    // ignore
                }
                return original.call(this, props, ref);
            };
        };

        if (typeof viewCandidate?.render === 'function') {
            viewCandidate.render = wrapRender(viewCandidate.render);
            return;
        }

        if (typeof viewCandidate === 'function') {
            reactNative.View = wrapRender(viewCandidate);
        }
    } catch {
        // ignore
    }
}

function configureForegroundNotificationHandler(Notifications: ExpoNotificationsModule): void {
    // Suppresses same-session notifications and respects the foregroundBehavior setting.
    Notifications.setNotificationHandler({
        handleNotification: async (notification) => {
        // One owner names the arrival's exact Home, event and channel, applies
        // exact-Home same-Session suppression and asks the delivery-plan owner.
        const { resolveForegroundNotificationBehavior } = await import('@/activity/notifications/resolveForegroundNotificationBehavior');
        const foregroundBehavior = await resolveForegroundNotificationBehavior({
            content: notification.request.content,
            localSettings: storage.getState().localSettings,
            now: new Date(),
            isSessionVisible: (address) => isSessionSurfaceVisible(address.sessionId, address.serverId),
        });

        switch (foregroundBehavior) {
            case 'off':
                return { shouldPlaySound: false, shouldSetBadge: true, shouldShowBanner: false, shouldShowList: false };
            case 'silent':
                return { shouldPlaySound: false, shouldSetBadge: true, shouldShowBanner: true, shouldShowList: true };
            case 'full':
            default:
                return { shouldPlaySound: true, shouldSetBadge: true, shouldShowBanner: true, shouldShowList: true };
        }
        },
    });
}

function configureAndroidNotificationChannels(Notifications: ExpoNotificationsModule): void {
    if (Platform.OS !== 'android') return;
    void ensureAndroidBundledNotificationChannel('ready', resolveHappierNotificationSoundId('task_failed'))?.catch(() => {});

    const channelConfigs = [
        {
            id: PUSH_NOTIFICATION_ANDROID_CHANNEL_IDS.defaultV1,
            name: t('notifications.channels.default'),
            importance: Notifications.AndroidImportance.MAX,
        },
        {
            id: PUSH_NOTIFICATION_ANDROID_CHANNEL_IDS.defaultSoftV1,
            name: t('notifications.channels.default'),
            importance: Notifications.AndroidImportance.MAX,
            sound: resolveAndroidNotificationSoundName('soft'),
        },
        {
            id: PUSH_NOTIFICATION_ANDROID_CHANNEL_IDS.defaultUrgentV1,
            name: t('notifications.channels.default'),
            importance: Notifications.AndroidImportance.MAX,
            sound: resolveAndroidNotificationSoundName('urgent'),
        },
        {
            id: PUSH_NOTIFICATION_ANDROID_CHANNEL_IDS.defaultSilentV1,
            name: t('notifications.channels.default'),
            importance: Notifications.AndroidImportance.MAX,
            sound: null,
        },
        {
            id: PUSH_NOTIFICATION_ANDROID_CHANNEL_IDS.permissionRequestsV1,
            name: t('notifications.channels.permissionRequests'),
            importance: Notifications.AndroidImportance.MAX,
        },
        {
            id: PUSH_NOTIFICATION_ANDROID_CHANNEL_IDS.permissionRequestsSoftV1,
            name: t('notifications.channels.permissionRequests'),
            importance: Notifications.AndroidImportance.MAX,
            sound: PUSH_NOTIFICATION_BUNDLED_SOUND_FILES.soft.androidSoundName,
        },
        {
            id: PUSH_NOTIFICATION_ANDROID_CHANNEL_IDS.permissionRequestsUrgentV1,
            name: t('notifications.channels.permissionRequests'),
            importance: Notifications.AndroidImportance.MAX,
            sound: PUSH_NOTIFICATION_BUNDLED_SOUND_FILES.urgent.androidSoundName,
        },
        {
            id: PUSH_NOTIFICATION_ANDROID_CHANNEL_IDS.permissionRequestsSilentV1,
            name: t('notifications.channels.permissionRequests'),
            importance: Notifications.AndroidImportance.MAX,
            sound: null,
        },
        {
            id: PUSH_NOTIFICATION_ANDROID_CHANNEL_IDS.userActionRequestsV1,
            name: t('notifications.channels.userActionRequests'),
            importance: Notifications.AndroidImportance.HIGH,
        },
        {
            id: PUSH_NOTIFICATION_ANDROID_CHANNEL_IDS.userActionRequestsSoftV1,
            name: t('notifications.channels.userActionRequests'),
            importance: Notifications.AndroidImportance.HIGH,
            sound: PUSH_NOTIFICATION_BUNDLED_SOUND_FILES.soft.androidSoundName,
        },
        {
            id: PUSH_NOTIFICATION_ANDROID_CHANNEL_IDS.userActionRequestsUrgentV1,
            name: t('notifications.channels.userActionRequests'),
            importance: Notifications.AndroidImportance.HIGH,
            sound: PUSH_NOTIFICATION_BUNDLED_SOUND_FILES.urgent.androidSoundName,
        },
        {
            id: PUSH_NOTIFICATION_ANDROID_CHANNEL_IDS.userActionRequestsSilentV1,
            name: t('notifications.channels.userActionRequests'),
            importance: Notifications.AndroidImportance.HIGH,
            sound: null,
        },
    ] as const;

    for (const channel of channelConfigs) {
        const channelSound = 'sound' in channel ? channel.sound : undefined;
        void Notifications.setNotificationChannelAsync(channel.id, {
            name: channel.name,
            importance: channel.importance,
            vibrationPattern: [0, 250, 250, 250],
            lightColor: '#FF231F7C',
            showBadge: true,
            ...('sound' in channel ? { sound: channelSound } : {}),
        }).catch(() => {});
    }
}

void (async () => {
    if (embedWindowContext || desktopWindowContext.role !== 'primary') return;
    try {
        const Notifications = await loadExpoNotifications();
        configureForegroundNotificationHandler(Notifications);
        configureAndroidNotificationChannels(Notifications);
        if (Platform.OS !== 'web') {
            const { configureNotificationCategories } = await import('@/activity/notifications/configureNotificationCategories');
            await configureNotificationCategories(Notifications);
        }
    } catch {
        // Native notification modules are optional in local dev clients; startup must still render.
    }
})();

export {
    // Catch any errors thrown by the Layout component.
    ErrorBoundary,
} from 'expo-router';

// Configure splash screen
SplashScreen.setOptions({
    fade: true,
    duration: 300,
})
SplashScreen.preventAutoHideAsync();

// NEVER ENABLE REMOTE LOGGING IN PRODUCTION
// This is for local debugging with AI only
// So AI will have all the logs easily accessible in one file for analysis
if (!embedWindowContext && readAiAutoDebugRemoteLoggingEnabled()) {
    monkeyPatchConsoleForRemoteLoggingForFasterAiAutoDebuggingOnlyInLocalBuilds()
}
if (!embedWindowContext) {
    installBugReportConsoleCapture({ maxEntries: 300 });
    configureBugReportUserActionTrail({ maxActions: 300 });
}

if (shouldCaptureRnwUnexpectedTextNodeStacks()) {
    installRnwUnexpectedTextNodeStackCaptureOnce();
    installReactCreateElementUnexpectedTextNodeCaptureOnce();
    installReactJsxRuntimeUnexpectedTextNodeCaptureOnce();
    installReactNativeViewRenderUnexpectedTextNodeCaptureOnce();
}

let lock = new AsyncLock();
let loaded = false;
let suppressFontTimeoutErrorsUntilMs = 0;
let webFontLoadAttemptedAtMs = 0;

async function loadFonts() {
    await lock.inLock(async () => {
        if (loaded) {
            return;
        }
        loaded = true;
        // Prefer DOM detection over Platform.OS so web builds remain resilient even if Platform.OS is
        // surprising in some environments.
        const isWeb = Platform.OS === 'web' || (typeof document !== 'undefined');

        const isWebAutomation = isWeb &&
            typeof navigator !== 'undefined' &&
            (navigator as any).webdriver === true;

        const isFontTimeoutSuppressionEnabled = (() => {
            if (isWebAutomation) return true;
            const raw = String(process.env.PUBLIC_EXPO_WEB_SUPPRESS_FONT_TIMEOUT_OVERLAY ?? '').trim().toLowerCase();
            return raw === '1' || raw === 'true' || raw === 'yes' || raw === 'on';
        })();

        const suppressFontTimeoutBootWindowMs =
            Number(process.env.PUBLIC_EXPO_WEB_FONT_TIMEOUT_SUPPRESS_BOOT_WINDOW_MS) || 20_000;
        const suppressFontTimeoutAttemptWindowMs =
            Number(process.env.PUBLIC_EXPO_WEB_FONT_TIMEOUT_SUPPRESS_ATTEMPT_WINDOW_MS) || 60_000;

        // expo-font uses FontFaceObserver on web with a hard-coded 6s timeout; in practice, timeouts
        // can surface as uncaught errors or unhandled rejections during startup even when font files
        // are reachable. Only suppress this signature when explicitly enabled (automation contexts by
        // default), to avoid hiding unrelated startup errors for real users.
        if (isWeb && isFontTimeoutSuppressionEnabled) {
            suppressFontTimeoutErrorsUntilMs = Date.now() + suppressFontTimeoutBootWindowMs;
        }

        if (
            isWeb &&
            isFontTimeoutSuppressionEnabled &&
            typeof window !== 'undefined' &&
            typeof window.addEventListener === 'function'
        ) {
            // expo-font uses FontFaceObserver on web. In practice, it can emit unhandled timeout
            // rejections in some environments (including automation), even when callers ignore the
            // load promise. Suppress only that known FontFaceObserver timeout case.
            window.addEventListener('unhandledrejection', (event: any) => {
                const reason = event?.reason;
                const message = typeof reason?.message === 'string' ? reason.message : '';
                const stack = typeof reason?.stack === 'string' ? reason.stack : '';
                const stackLower = stack.toLowerCase();
                // FontFaceObserver timeouts can surface with either a useful stack, or an empty stack
                // string (depending on environment). Suppress only this known timeout signature.
                const inBootWindow = Date.now() < suppressFontTimeoutErrorsUntilMs;
                const inFontAttemptWindow =
                    webFontLoadAttemptedAtMs > 0 &&
                    (Date.now() - webFontLoadAttemptedAtMs) < suppressFontTimeoutAttemptWindowMs;
                const matchesFontTimeoutSignature =
                    stackLower.includes('fontfaceobserver')
                    || (isWebAutomation && !stack && (inBootWindow || inFontAttemptWindow));
                if (message.includes('ms timeout exceeded') && matchesFontTimeoutSignature) {
                    if (typeof event.preventDefault === 'function') event.preventDefault();
                    // Prevent dev overlays (and other listeners) from surfacing this known-safe startup
                    // timeout by stopping propagation when supported.
                    if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
                    if (typeof event.stopPropagation === 'function') event.stopPropagation();
                }
            });

            // Some environments surface the same FontFaceObserver timeout as an uncaught error
            // (instead of an unhandled rejection). Suppress only this known timeout signature.
            window.addEventListener('error', (event: any) => {
                const err = event?.error;
                const message =
                    (typeof err?.message === 'string' ? err.message : '') ||
                    (typeof event?.message === 'string' ? event.message : '');
                const stack = typeof err?.stack === 'string' ? err.stack : '';
                const stackLower = stack.toLowerCase();
                const inBootWindow = Date.now() < suppressFontTimeoutErrorsUntilMs;
                const inFontAttemptWindow =
                    webFontLoadAttemptedAtMs > 0 &&
                    (Date.now() - webFontLoadAttemptedAtMs) < suppressFontTimeoutAttemptWindowMs;
                const matchesFontTimeoutSignature =
                    stackLower.includes('fontfaceobserver')
                    || (isWebAutomation && !stack && (inBootWindow || inFontAttemptWindow));
                if (message.includes('ms timeout exceeded') && matchesFontTimeoutSignature) {
                    if (typeof event.preventDefault === 'function') event.preventDefault();
                    if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
                    if (typeof event.stopPropagation === 'function') event.stopPropagation();
                }
            });
        }

        const fontMap = {
            ...loadBundledFontAssets(),
            ...FontAwesome.font,
            ...Ionicons.font,
        };

        // On web, expo-font uses FontFaceObserver with a hard-coded ~6s timeout. In practice, this
        // can time out (and surface as uncaught errors / unhandled rejections) even when font files
        // are reachable. Avoid expo-font entirely on web and inject `@font-face` rules instead.
        if (isWeb) {
            try {
                webFontLoadAttemptedAtMs = Date.now();
                await installWebFontFaces(fontMap);
            } catch {
                // Do not surface font init issues on web.
            }
            return;
        }

        // Native platforms: register bundled fonts; boot can use platform fallback meanwhile.
        await loadExpoFontsAsync(fontMap);
    });
}

function getSodiumReady(): PromiseLike<unknown> {
    if (process.env.EXPO_OS === 'ios' || process.env.EXPO_OS === 'android') {
        // Native uses the synchronous tweetnacl adapter (`libsodium.lib.ts` has `ready: Promise.resolve()`),
        // so cold open does not need to eagerly require or evaluate tweetnacl while `_layout.tsx` loads.
        return Promise.resolve();
    }
    return import('@/encryption/libsodium.lib').then((mod) => mod.default.ready);
}

function EmbedRootLayout() {
    useWebRootCanvasPresentation(false);
    return <AppPresentationPlatformProvider><WebCryptoStartupGate><EmbedAppBoot /></WebCryptoStartupGate></AppPresentationPlatformProvider>;
}

function EmbedAppBoot() {
    const [ready, setReady] = React.useState(false);
    const [error, setError] = React.useState<Error | null>(null);
    React.useEffect(() => {
        let cancelled = false;
        void runAppBootSequence({
            onPhase: reportDesktopAppBootPhase,
            context: 'embed',
            loadFonts,
            sodiumReady: getSodiumReady(),
            resolveCredentials: () => resolveBootCredentials(Platform.OS),
            prepareWarmCache: prepareWarmCacheStorage,
            prepareSessionDrafts: prepareSessionDraftPersistenceStorage,
            prepareTranslations: () => preloadTranslations(),
            restoreSync: restoreConnectionToActiveServer,
            onReady: () => {
                if (cancelled) return;
                setReady(true);
                void hideAppSplash().catch(() => {});
            },
        }).catch((cause: unknown) => {
            if (cancelled) return;
            setError(cause instanceof Error ? cause : new Error('Failed to initialize embed', { cause }));
            void hideAppSplash().catch(() => {});
        });
        return () => { cancelled = true; };
    }, []);
    if (error) throw error;
    if (!ready) return null;
    return <DeferredEmbedAppShell />;
}

function FullAppRootLayout() {
    React.useEffect(() => {
        if (Platform.OS === 'web' && desktopHostKind() === 'tauri') {
            return installTauriExternalLinkClicks();
        }
    }, []);
    useWebUiFontScale();

    const onRestart = React.useCallback(() => {
        if (Platform.OS === 'web') {
            try {
                (globalThis as any).location?.reload?.();
            } catch {
                // ignore
            }
            return;
        }

        void import('expo-updates')
            .then((Updates) => Updates.reloadAsync())
            .catch(() => {});
    }, []);

    return (
        <AppPresentationPlatformProvider>
            <CompanionNoDragRegionProvider>
            <GlassMaterialRuntime>
            <ThemeProfileRuntimeSync enabled={!embedWindowContext} />
            <WebCryptoStartupGate>
                <AppCrashRecoveryBoundary
                    onRestart={onRestart}
                    onError={(error) => captureExceptionIfEnabled(error)}
                >
                    <StepMotionStage><AppBoot onRestart={onRestart} /></StepMotionStage>
                </AppCrashRecoveryBoundary>
            </WebCryptoStartupGate>
            </GlassMaterialRuntime>
            </CompanionNoDragRegionProvider>
        </AppPresentationPlatformProvider>
    );
}

/** Recovery enters through the same retained-destination owner as ordinary navigation. */
function RestartBugReportNavigation(props: Readonly<{ pending: boolean; onDispatched: () => void }>) {
    const router = useDestinationRouter();
    // Reads only whether the workspace hosts the route, so tab and query writes do not wake it.
    const workspaceActive = useWorkspaceNavigationActive();
    // The provider also exists on native, where the stack owns navigation and
    // an inactive workspace is not a hydration barrier for that stack.
    const ready = Platform.OS !== 'web' || workspaceActive;
    React.useEffect(() => {
        if (!props.pending || !ready) return;
        try {
            router.push('/settings/report-issue');
            props.onDispatched();
        } catch {
            console.warn('[bug-report] Could not open the saved crash report');
        }
    }, [props.onDispatched, props.pending, ready, router]);
    return null;
}

const GESTURE_HANDLER_ROOT_STYLE = { flex: 1 } as const;
const POSTHOG_AUTOCAPTURE = { captureScreens: false } as const;
const EMPTY_SEGMENTS: readonly string[] = Object.freeze([]);

/** Isolated leaf so route/session switches do not re-render AppBoot and all root providers. */
const AppBootScreenTracker = React.memo(function AppBootScreenTracker(): null {
    useTrackScreens();
    return null;
});

/** Isolated leaf so pathname changes clear non-session visibility without re-rendering AppBoot. */
const AppBootSessionVisibilityRouteSync = React.memo(function AppBootSessionVisibilityRouteSync(): null {
    const pathname = useCurrentRoutePathname();
    React.useEffect(() => {
        clearSessionSurfaceVisibilityForNonSessionRoute(pathname);
    }, [pathname]);
    return null;
});

/** Isolated leaf that holds the web launch curtain only while standalone lazy routes mount. */
const AppBootLaunchCurtainHold = React.memo(function AppBootLaunchCurtainHold(props: Readonly<{ enabled: boolean }>): null {
    const pathname = useCurrentRoutePathname();
    const launchDestinationMounted = useLaunchDestinationBodyMounted();
    const waitsForStandaloneRoute = isTerminalConnectWebPathname(pathname) || pathname === HOME_RECOVERY_ROUTE;
    useLaunchCurtainHold(props.enabled && waitsForStandaloneRoute && !launchDestinationMounted);
    return null;
});

/** Captures initial route segments only while boot is still pending (before onAuthResolved). */
const AppBootFirstOpenSegmentsSync = React.memo(function AppBootFirstOpenSegmentsSync(props: Readonly<{
    segmentsRef: React.MutableRefObject<readonly string[]>;
}>): null {
    const segments = useCurrentRouteSegments();
    props.segmentsRef.current = segments;
    return null;
});

/** Narrow boolean leaf so session/route switches do not re-render AppBoot for favicon gating. */
const AppBootFaviconPermissionIndicator = React.memo(function AppBootFaviconPermissionIndicator(): React.ReactElement | null {
    const isTerminalConnectRoute = useCurrentRoutePathnameSelector(isTerminalConnectWebPathname);
    return isTerminalConnectRoute ? null : <DeferredFaviconPermissionIndicator />;
});

/** Narrow boolean leaf so session/route switches do not re-render AppBoot for docked composer gating. */
const AppBootDockedHostGate = React.memo(function AppBootDockedHostGate(props: React.PropsWithChildren<Readonly<{
    fullChrome: boolean;
}>>): React.ReactElement {
    const isTerminalConnectRoute = useCurrentRoutePathnameSelector(isTerminalConnectWebPathname);
    return props.fullChrome && !isTerminalConnectRoute
        ? <SignedInNewSessionDockedHost>{props.children}</SignedInNewSessionDockedHost>
        : <>{props.children}</>;
});

/** Observes welcome-route status only while the desktop first-open overlay is actively eligible. */
const AppBootWelcomeShellLayoutBridge = React.memo(function AppBootWelcomeShellLayoutBridge(props: Readonly<{
    onAcknowledgeLayout?: (event: LayoutChangeEvent) => void;
    children: (onLayout: ((event: LayoutChangeEvent) => void) | undefined) => React.ReactElement;
}>): React.ReactElement {
    const segments = useCurrentRouteSegments();
    return props.children(isWelcomeRoute(segments) ? undefined : props.onAcknowledgeLayout);
});

function AppBoot({ onRestart }: Readonly<{ onRestart: () => void }>) {
    //
    // Init sequence
    //
    const isDesktopOverlayWindow = desktopWindowContext.role === 'presenter';
    const isFirstOpenPresenter = getDesktopHostWindowLabel() === 'first_open_overlay';
    const primaryRealm = desktopWindowContext.role === 'primary';
    const fullChrome = desktopWindowContext.chrome === 'full';
    const [initState, setInitState] = React.useState<AppBootReadyState | null>(null);
    const bootReady = initState !== null;
    const [bootError, setBootError] = React.useState<Error | null>(null);
    const storageOpenFailed = bootError instanceof BrowserRecordDatabaseOpenError;
    const [bootPhase, setBootPhase] = React.useState<AppBootPhase | null>(null);
    const [restartBugReportPending, setRestartBugReportPending] = React.useState(false);
    const restartBugReportIntent = React.useRef<Promise<boolean> | null>(null);
    const onRestartBugReportDispatched = React.useCallback(() => setRestartBugReportPending(false), []);

    React.useEffect(() => {
        if (!bootReady || !primaryRealm) return;
        let current = true;
        // Account/catalog admission can withdraw the workspace subtree. Keep its
        // one-time recovery request here until that owner can accept navigation.
        restartBugReportIntent.current ??= consumeRestartBugReportIntent();
        void restartBugReportIntent.current.then((requested) => {
            if (current) setRestartBugReportPending(requested);
        }).catch(() => {
            console.warn('[bug-report] Could not read the restart report intent');
        });
        return () => { current = false; };
    }, [bootReady, primaryRealm]);

    const firstOpenSegments = React.useRef<readonly string[]>(EMPTY_SEGMENTS);
    const { opening, Host: OpeningHost, admitOpening, onShellLayout } = useFirstOpenBoot(false);
    // The main web window shows one Loading planet from the HTML shell to the first destination drawn.
    const launchCurtain = primaryRealm && Platform.OS === 'web' && !isFirstOpenPresenter;
    React.useLayoutEffect(() => {
        if (!launchCurtain || storageOpenFailed) finishLaunchCurtain();
    }, [launchCurtain, storageOpenFailed]);
    const renderFirstOpen = (content: React.ReactNode, launch?: React.ReactNode) => (
        <>
            <AppBootScreenTracker />
            <AppBootSessionVisibilityRouteSync />
            {launchCurtain ? <AppBootLaunchCurtainHold enabled={launchCurtain} /> : null}
            {!bootReady ? <AppBootFirstOpenSegmentsSync segmentsRef={firstOpenSegments} /> : null}
            {launch}
            {/* The host must wrap the first navigator mount. Inserting it after boot
                discards Expo's hydrated child state, including the initial link. */}
            {opening ? (
                <OpeningHost opening={opening} bootPending={launch !== undefined}>{content}</OpeningHost>
            ) : content}
            {launchCurtain ? <LaunchCurtain /> : null}
        </>
    );

    React.useEffect(() => {
        if (isFirstOpenPresenter) {
            // The opening only draws a forwarded view model. Its route can warm
            // immediately while the ordinary font faces and messages load.
            void loadFonts().catch(() => {});
            void Promise.resolve(preloadTranslations()).catch(() => {});
            return;
        }
        let cancelled = false;
        let releaseOpening: ReturnType<typeof admitOpening>;
        const runBoot = nativeSecondaryWindow ? runDesktopAppWindowBootSequence : runAppBootSequence;
        const context = process.env.EXPO_PUBLIC_HAPPIER_DEMO_BUILD === '1'
            ? 'demo' : isDesktopOverlayWindow ? 'presenter' : 'app';
        void runBoot({
            context,
            onPhase: (phase) => {
                reportDesktopAppBootPhase(phase);
                // Phases passed within one task batch into one render: only a phase that is
                // still current when React renders (a held credential read) is ever drawn.
                if (!cancelled) setBootPhase(phase);
            },
            loadFonts,
            sodiumReady: getSodiumReady(),
            resolveCredentials: () => nativeSecondaryWindow
                ? resolveDesktopAppWindowBootCredentials(Platform.OS)
                : browserAppWindow === null ? Promise.resolve(null)
                    : resolveBootCredentials(Platform.OS, browserAppWindow && {
                        serverId: browserAppWindow.homeId, accountId: browserAppWindow.accountId,
                    }),
            prepareWarmCache: prepareWarmCacheStorage,
            waitForWarmCache: Platform.OS === 'ios' || Platform.OS === 'android',
            prepareSessionDrafts: prepareSessionDraftPersistenceStorage,
            prepareTranslations: () => preloadTranslations(),
            restoreSync: isDesktopOverlayWindow ? null : restoreConnectionToActiveServer,
            onAuthResolved: (accountRestored) => {
                if (cancelled || !primaryRealm) return;
                const candidate = desktopHostKind() === 'tauri' ? readWebRuntimeFirstOpenCandidate() ?? null : undefined;
                const decision = resolveFirstOpen({
                    segments: firstOpenSegments.current,
                    accountRestored,
                    desktopCandidate: candidate,
                });
                releaseOpening = admitOpening(decision, candidate);
            },
            onReady: (state) => {
                if (!cancelled) setInitState(state);
            },
        }).catch((error: unknown) => {
            if (cancelled) return;
            setBootError(error instanceof Error ? error : new Error('Failed to initialize app storage', { cause: error }));
            void hideAppSplash().catch(() => {});
        });
        return () => {
            cancelled = true;
            releaseOpening?.();
        };
    }, [admitOpening, isDesktopOverlayWindow, isFirstOpenPresenter, primaryRealm]);

    // The Loading mark releases the native splash on its first frame (AppLaunchState); a ready boot releases it too.
    React.useEffect(() => {
        if (initState) {
            setTimeout(() => {
                hideAppSplash();
            }, 100);
        }
    }, [initState]);


    //
    // Not inited
    //

    if (storageOpenFailed) {
        const desktop = isDesktopHost();
        return <AppBlockingScreen
            testID="app-boot-storage-recovery"
            title={t('appBoot.storageUnavailableTitle')}
            subtitle={t(desktop ? 'appBoot.storageUnavailableDesktopReason' : 'appBoot.storageUnavailableWebReason')}
            actions={desktop ? [] : [{
                testID: 'app-boot-reload',
                label: t('webCryptoGate.reload'),
                onPress: onRestart,
                variant: 'primary',
            }]}
        />;
    }
    if (bootError) throw bootError;
    if (!initState && !isFirstOpenPresenter) {
        const pending = <AppBootPendingSurface phase={bootPhase} />;
        // Every platform's boot draws the Loading mark; on phones its first frame takes over from the native splash.
        return primaryRealm
            ? renderFirstOpen(null, <AppLaunchState testID="app-boot-loading">{pending}</AppLaunchState>)
            : renderFirstOpen(pending);
    }

    //
    // Boot
    //

    const routeNavigation = (
        <VoiceEnergyAppProvider>
            <SidebarNavigator />
        </VoiceEnergyAppProvider>
    );
    const realtimeRouteContent = primaryRealm ? <RealtimeProvider>{routeNavigation}</RealtimeProvider> : routeNavigation;
    const routeContent = desktopWindowContext.chrome === 'destination'
        ? realtimeRouteContent
        : <AppActivityOwner>{realtimeRouteContent}</AppActivityOwner>;

    const rootAuthenticated = initState?.authenticatedDisplay ?? (initState?.credentials != null);
    const rootShellBody = primaryRealm && isPersonalHomeBootstrapRuntimeHost()
        ? <DeferredPersonalHomeBootstrapRuntimeMount>{routeContent}</DeferredPersonalHomeBootstrapRuntimeMount>
        : routeContent;
    const appShellWithRootDesktopDragSurface = opening?.decision === 'overlay-eligible' ? (
        <AppBootWelcomeShellLayoutBridge onAcknowledgeLayout={onShellLayout}>
            {(effectiveOnLayout) => (
                <RootShellChromeFrame
                    onLayout={effectiveOnLayout}
                    isAuthenticated={rootAuthenticated}
                    fullChrome={fullChrome}
                >
                    {rootShellBody}
                </RootShellChromeFrame>
            )}
        </AppBootWelcomeShellLayoutBridge>
    ) : (
        <RootShellChromeFrame
            onLayout={onShellLayout}
            isAuthenticated={rootAuthenticated}
            fullChrome={fullChrome}
        >
            {rootShellBody}
        </RootShellChromeFrame>
    );

    const appContent = (
        <ThemePreferenceTransitionHost>
            <HorizontalSafeAreaRoot>
                <DeferredCurrentUiContextActionHost />
                <DeferredOrganizationPolicyDiagnostic />
                {/* Routes and hosted workspace destinations share the retained source owner.
                    Keep its portal beneath the same keyboard and current-UI contexts. */}
                <BrowserPresentationRetentionProvider>
                    <AppBootDockedHostGate fullChrome={fullChrome}>
                        {appShellWithRootDesktopDragSurface}
                    </AppBootDockedHostGate>
                </BrowserPresentationRetentionProvider>
                {DEMO_ROOT_CHROME}
            </HorizontalSafeAreaRoot>
        </ThemePreferenceTransitionHost>
    );
    /*
     * Voice/realtime still wrap `SidebarNavigator`, which renders the sidebar voice
     * surface above the nested route layout. They intentionally live inside the Personal Home
     * content gate: the stable root canvas/chrome and normal route stay mounted during automatic
     * Home startup, while explicit existing-Home and recovery decisions still hold the route.
     */
    let providers = (
        <SafeAreaProvider initialMetrics={initialWindowMetrics}>
            <KeyboardProvider>
                <GestureHandlerRootView style={GESTURE_HANDLER_ROOT_STYLE}>
                    <WindowFoldMetricsProvider>
                    {/*
                      * Keyed on the boot auth generation: `0` on every normal boot, so the key never
                      * changes and nothing remounts. It only advances when a keychain read that missed
                      * its boot deadline lands afterwards, which is how a recovered session is adopted
                      * instead of the user silently appearing signed out.
                      */}
                    {isDesktopOverlayWindow ? (
                        <GlassNavigationThemeProvider>
                            <ModalProvider>
                                <HorizontalSafeAreaRoot><Slot /></HorizontalSafeAreaRoot>
                            </ModalProvider>
                        </GlassNavigationThemeProvider>
                    ) : <RootBootAuthProvider state={initState}>
                        <GlassNavigationThemeProvider>
                            <StatusBarProvider />
                            <AppPaneModalProvider>
                                <WebServerOverrideGate>
                                <ConcurrentSessionCacheRuntime>
                                <SessionCockpitChromeRegistryProvider>
                                <AuthenticatedTeamSetupPlanProvider>
                                <WorkspaceAppShellProvider browserWindow={browserAppWindow}>
                                {primaryRealm ? <RestartBugReportNavigation pending={restartBugReportPending} onDispatched={onRestartBugReportDispatched} /> : null}
                                <NewSessionShellHostProvider>
                                <MainAppTabStateProvider>
                                <CurrentUiContextProvider>
                                <BotsRosterRuntimeProvider>
                                <CommandPaletteProvider>
                                    {appContent}
                                </CommandPaletteProvider>
                                </BotsRosterRuntimeProvider>
                                </CurrentUiContextProvider>
                                </MainAppTabStateProvider>
                                </NewSessionShellHostProvider>
                                {!embedWindowContext ? <DeferredThemeTryBarHost /> : null}
                                </WorkspaceAppShellProvider>
                                </AuthenticatedTeamSetupPlanProvider>
                                </SessionCockpitChromeRegistryProvider>
                                </ConcurrentSessionCacheRuntime>
                                </WebServerOverrideGate>
                            </AppPaneModalProvider>
                        </GlassNavigationThemeProvider>
                    </RootBootAuthProvider>}
                    </WindowFoldMetricsProvider>
                </GestureHandlerRootView>
            </KeyboardProvider>
        </SafeAreaProvider>
    );
    if (tracking) {
        providers = (
            <>
                <DeferredSettingsAnalyticsRuntime />
                {providers}
            </>
        );
        if (tracking.client) {
            providers = <PostHogProvider client={tracking.client} autocapture={POSTHOG_AUTOCAPTURE}>{providers}</PostHogProvider>;
        }
    }

    return renderFirstOpen(
        <>
            {primaryRealm ? <AppBootFaviconPermissionIndicator /> : null}
            {providers}
        </>
    );
}

// The demo root projection's own presentation (Try this progress and its desktop card), above the shell.
// The literal flag keeps demo bytes out of every other build.
let DEMO_ROOT_CHROME: React.ReactNode = null;
if (process.env.EXPO_PUBLIC_HAPPIER_DEMO_BUILD === '1') {
    const { DemoRootChrome } = require('../demoMode/ui/DemoRootChrome') as typeof import('../demoMode/ui/DemoRootChrome');
    DEMO_ROOT_CHROME = <DemoRootChrome />;
}

/** Sidebar and global Voice share the same authenticated personal-session census. */
function RootBootAuthProvider({ state, children }: { state: AppBootReadyState | null; children: React.ReactNode }) {
    if (process.env.EXPO_PUBLIC_HAPPIER_DEMO_BUILD === '1') {
        return <InjectedAuthProvider credentials={null} authenticatedDisplay={state?.authenticatedDisplay}>{children}</InjectedAuthProvider>;
    }
    return <AuthProvider initialCredentials={state?.credentials ?? null}>{children}</AuthProvider>;
}

function AppActivityOwner(props: React.PropsWithChildren): React.ReactElement {
    const { isAuthenticated } = useAuth();
    const launchUsable = useLaunchUsable();
    const desktopHost = isDesktopHost();
    const receiverBackgroundReady = launchUsable && (Platform.OS !== 'web' || desktopHost);
    const WorkSources = Platform.OS === 'ios' || desktopHost ? InboxWorkSourcesBoundary : React.Fragment;
    return <ActivityPersonalSessionMembershipProvider enabled={isAuthenticated} receiverBackgroundReady={receiverBackgroundReady}>
        <WorkSources>{props.children}</WorkSources>
    </ActivityPersonalSessionMembershipProvider>;
}

function SignedInNewSessionDockedHost(props: React.PropsWithChildren) {
    const { isAuthenticated } = useAuth();
    return <SideChatHost enabled={isAuthenticated}>
        <View style={GESTURE_HANDLER_ROOT_STYLE}>
            {props.children}
            {isAuthenticated ? <DeferredNewSessionDockedRuntime /> : null}
        </View>
    </SideChatHost>;
}

/** Breakpoint geometry updates this frame without rebuilding the boot/provider/route tree. */
function RootShellChromeFrame(props: React.PropsWithChildren<Readonly<{
    onLayout?: (event: LayoutChangeEvent) => void;
    isAuthenticated: boolean;
    fullChrome: boolean;
}>>) {
    const { isAuthenticated } = useAuth();
    const isTerminalConnectRoute = useCurrentRoutePathnameSelector(isTerminalConnectWebPathname);
    const chromeSafeArea = useChromeSafeAreaInsets();
    const isTablet = useIsTablet();
    const desktopHost = isDesktopHost();
    const chromeHost = !props.fullChrome ? 'none' : resolveAppShellChromeHost({
        isAuthenticated: props.isAuthenticated,
        isDesktopHost: desktopHost,
        isTablet,
        isTerminalConnectRoute,
    });
    const shell = <View onLayout={props.onLayout} style={{ flex: 1, position: 'relative' }}>
        {chromeHost === 'narrow-desktop-fallback' ? <DeferredDesktopFallbackShellChrome chromeSafeArea={chromeSafeArea} /> : null}
        <View style={{ flex: 1 }}>{props.children}</View>
    </View>;
    return <DesktopMainContentDragSurface
        enabled={(chromeHost === 'unauth-shell' || chromeHost === 'narrow-desktop-fallback') && Platform.OS === 'web' && desktopHost}
        leftOffsetPx={0} style={{ flex: 1 }}>
        {props.fullChrome ? <UpdatesSummaryProvider enabled={isAuthenticated}>{shell}</UpdatesSummaryProvider> : shell}
    </DesktopMainContentDragSurface>;
}

// This realm chooses its boot owner once. Route navigation cannot start another runtime.
const RootLayout = embedWindowContext ? EmbedRootLayout : wrapWithSentryIfEnabled(FullAppRootLayout);
export default RootLayout;
