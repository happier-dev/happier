import './sources/boot/configureZodLocale';
import './sources/boot/installDemoStorageAtEntry';
import '@expo/metro-runtime';
import { installAbortSignalThrowIfAborted } from './sources/boot/installAbortSignalThrowIfAborted';
import { installUtf8TextDecoder } from './sources/boot/installUtf8TextDecoder';
import { installWorkspaceBrowserHistory } from './sources/components/appShell/workspace/workspaceBrowserHistory';
import { desktopHostKind, getDesktopHostWindowLabel } from './sources/utils/platform/desktopHost';
import { resolveDesktopWindowContext } from './sources/desktop/window/isDesktopAuxiliaryWindowContext';
import { installWebReactPerformanceMeasureCleanup } from './sources/dev/webReactPerformanceMeasures';
import { captureConnectedAccountOAuthCallbackUrl } from './sources/sync/ops/connectedAccounts/connectedAccountOAuthCallbackUrl';
import { syncPerformanceTelemetry } from './sources/sync/runtime/syncPerformanceTelemetry';

syncPerformanceTelemetry.captureAppJsStart();

// Force installation before consumers despite Metro inlineRequires.
installAbortSignalThrowIfAborted();

// Hermes: replace Expo's per-code-point TextDecoder before any response body is decoded.
installUtf8TextDecoder();

// Capture OAuth responses before Router can retain the initial address.
captureConnectedAccountOAuthCallbackUrl();

// This call forces evaluation despite Metro inlineRequires, before Router can
// install its URL mirror. WorkspaceProvider later binds the live transport.
installWorkspaceBrowserHistory();

declare const require: (id: string) => unknown;
if (process.env.EXPO_OS === 'web') {
    // Install Metro's async chunk loader (`globalThis.__loadBundleAsync`) before
    // any entry-level dynamic `import(...)` executes ahead of `expo-router/entry`.
    require('expo/src/async-require');
}
const desktopStartupRoute = process.env.EXPO_OS === 'web' && typeof window !== 'undefined' && desktopHostKind() === 'tauri' && getDesktopHostWindowLabel() === 'main'
    ? import('./sources/desktop/deepLinks/installDesktopDeepLinks').then(({ prepareTauriMainStartupRoute }) => prepareTauriMainStartupRoute())
    : undefined;

if (typeof window !== 'undefined') {
    try {
        const mod = require('./sources/utils/runtime/ensureGlobalBuffer');
        if (typeof mod === 'object' && mod !== null && 'ensureGlobalBuffer' in mod) {
            const ensure = (mod as { ensureGlobalBuffer?: unknown }).ensureGlobalBuffer;
            if (typeof ensure === 'function') {
                ensure();
            }
        }
    } catch {
        // ignore
    }
}

if (process.env.EXPO_OS === 'web' && typeof window !== 'undefined') {
    if (typeof __DEV__ !== 'undefined' && __DEV__ && typeof document !== 'undefined') {
        installWebReactPerformanceMeasureCleanup();
    }

    try {
        const mod = require('./sources/dev/webHmrOptOut/webHmrOptOut');
        if (typeof mod === 'object' && mod !== null && 'installWebHmrOptOutForWebTab' in mod) {
            const install = (mod as { installWebHmrOptOutForWebTab?: unknown }).installWebHmrOptOutForWebTab;
            if (typeof install === 'function') {
                install({
                    url: new URL(window.location.href),
                    sessionStorage: window.sessionStorage,
                    history: window.history,
                });
            }
        }
    } catch {
        // ignore
    }

    try {
        if (typeof __DEV__ !== 'undefined' && __DEV__ && typeof (window as unknown as { __TAURI__?: unknown }).__TAURI__ !== 'undefined') {
            const mod = require('./sources/desktop/mcp/installTauriMcpWebviewDriverScripts');
            if (typeof mod === 'object' && mod !== null && 'installTauriMcpWebviewDriverScripts' in mod) {
                const install = (mod as { installTauriMcpWebviewDriverScripts?: unknown }).installTauriMcpWebviewDriverScripts;
                if (typeof install === 'function') {
                    install();
                }
            }
        }
    } catch {
        // ignore
    }
}

if (process.env.EXPO_OS !== 'web') {
    try {
        require('./sources/activity/adapters/ios/backgroundWake/defineLiveActivityBackgroundWakeTask');
    } catch {
        // Background wake is best-effort and native-only; unsupported runtimes keep booting normally.
    }
}

// Publish the single sync runtime before Router mounts consumers (including
// native headless tasks). Lazy screens import only its narrow public handle.
let demoBoot: Promise<unknown> | undefined;
let webRuntimeBoot: Promise<unknown> | undefined;
let nativeRuntimeBoot: Promise<unknown> | undefined;
if (process.env.EXPO_PUBLIC_HAPPIER_DEMO_BUILD === '1') {
    require('./sources/unistyles');
    const { bootDemoRuntime } = require('./sources/demoMode/runtime/demoBoot') as typeof import('./sources/demoMode/runtime/demoBoot');
    const url = new URL(window.location.href);
    demoBoot = bootDemoRuntime(url).then(({ featuredRoute }) => {
        if (window.location.href === url.href && featuredRoute.href !== url.href) {
            window.history.replaceState(window.history.state, '', featuredRoute.href);
        }
    });
} else if (process.env.EXPO_OS === 'web') {
    // Thin Tauri presenter overlays (/desktop/{activity-overlay,pet-overlay,capture,capture-selection,opening})
    // render without SyncEngine; configure Unistyles only before mounting Router.
    if (resolveDesktopWindowContext().role === 'presenter') {
        webRuntimeBoot = import('./sources/unistyles');
    } else {
        webRuntimeBoot = import('./sources/boot/bootWebRuntime');
        // Load SyncEngine in parallel with Unistyles + Router mount so expo-router/entry
        // never blocks behind the full sync engine graph.
        void import('./sources/sync/syncEngine').catch((error: unknown) => {
            void import('./sources/sync/sync').then(({ notifySyncRuntimeLoadFailure }) => {
                notifySyncRuntimeLoadFailure(error);
            }).catch(() => {});
        });
    }
} else {
    require('./sources/unistyles');
    const { initializeMobileOrganizationPolicy } = require('./sources/sync/domains/organizationPolicy/organizationPolicy') as
        typeof import('./sources/sync/domains/organizationPolicy/organizationPolicy');
    const policy = initializeMobileOrganizationPolicy();
    if (policy) {
        nativeRuntimeBoot = policy.then(() => require('./sources/sync/syncEngine'));
    } else {
        require('./sources/sync/syncEngine');
    }
}
// Android action broadcasts start the main React host without mounting Router.
// Define the existing notification task before either headless or UI delivery.
if (process.env.EXPO_OS !== 'web') {
    try {
        require('./sources/activity/notifications/backgroundWake/defineSessionChangedBackgroundWakeTask');
    } catch {
        console.warn('[notifications] Background notification task unavailable');
    }
    try {
        const { initializeIOSNotificationBackgroundResponses } = require('./sources/activity/notifications/runtime/iosNotificationBackgroundResponses') as {
            initializeIOSNotificationBackgroundResponses(): Promise<boolean>;
        };
        void initializeIOSNotificationBackgroundResponses();
    } catch {
        console.warn('[notifications] iOS background notification runtime unavailable');
    }
}
function mountRouter() {
    if (process.env.EXPO_OS === 'web' && typeof window !== 'undefined') {
        try {
            const { bootstrapTerminalConnectWebHash } = require('./sources/utils/path/terminalConnectWebBootstrap') as typeof import('./sources/utils/path/terminalConnectWebBootstrap');
            bootstrapTerminalConnectWebHash({
                url: new URL(window.location.href),
                sessionStorage: window.sessionStorage,
                history: window.history,
            });
        } catch {
            // The terminal route can read the original address if storage is unavailable.
        }
    }
    require('expo-router/entry');
}

if (demoBoot) {
    void demoBoot.then(mountRouter);
} else if (webRuntimeBoot && desktopStartupRoute) {
    void Promise.all([webRuntimeBoot, desktopStartupRoute.catch(() => undefined)]).then(mountRouter);
} else if (webRuntimeBoot) {
    void webRuntimeBoot.then(mountRouter);
} else if (desktopStartupRoute) {
    void desktopStartupRoute.then(mountRouter, mountRouter);
} else if (nativeRuntimeBoot) {
    void nativeRuntimeBoot.then(mountRouter);
} else {
    mountRouter();
}
