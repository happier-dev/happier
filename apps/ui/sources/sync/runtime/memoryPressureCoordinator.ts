import { AppState, Platform, type AppStateStatus } from 'react-native';
import { subscribeAppStateChange } from '@/utils/runtime/isRuntimeActive';

export type NativeMemoryPressureReason = 'memory_warning' | 'background';

export type NativeMemoryPressureShedder = Readonly<{
    id: string;
    /** Defaults to both `memory_warning` and `background`. */
    triggers?: readonly NativeMemoryPressureReason[];
    /**
     * Releases ONLY proven-refreshable caches (decoded images, recomputable view models,
     * reloadable static bundles, unmounted artifact bytecode). Must NEVER drop drafts,
     * transcript continuity, scroll position, or any authoritative user state.
     */
    shed: (reason: NativeMemoryPressureReason) => void | Promise<void>;
}>;

const registeredShedders = new Map<symbol, NativeMemoryPressureShedder>();
let memoryWarningSubscription: ReturnType<typeof AppState.addEventListener> | undefined;
let appStateChangeUnsubscribe: (() => void) | undefined;

function isNativePlatform(): boolean {
    return Platform.OS !== 'web';
}

function dispatchNativeMemoryPressure(reason: NativeMemoryPressureReason): void {
    if (!isNativePlatform()) return;
    for (const shedder of [...registeredShedders.values()]) {
        if (shedder.triggers && !shedder.triggers.includes(reason)) continue;
        try {
            const result = shedder.shed(reason);
            if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
                void Promise.resolve(result).catch(() => {});
            }
        } catch {
            // Isolate individual cache shedders so one failure never blocks other caches from shedding.
        }
    }
}

function attachNativeListenersIfNeeded(): void {
    if (!isNativePlatform()) return;
    if (!memoryWarningSubscription) {
        try {
            memoryWarningSubscription = AppState.addEventListener?.('memoryWarning', () => {
                dispatchNativeMemoryPressure('memory_warning');
            });
        } catch {
            // Some host environments have no AppState memoryWarning bridge.
        }
    }
    if (!appStateChangeUnsubscribe) {
        appStateChangeUnsubscribe = subscribeAppStateChange((nextState: AppStateStatus) => {
            if (nextState === 'background') {
                dispatchNativeMemoryPressure('background');
            }
        });
    }
}

function detachNativeListenersIfUnused(): void {
    if (registeredShedders.size > 0) return;
    const warningSub = memoryWarningSubscription;
    memoryWarningSubscription = undefined;
    (warningSub as { remove?: () => void } | undefined)?.remove?.();

    const stopChange = appStateChangeUnsubscribe;
    appStateChangeUnsubscribe = undefined;
    stopChange?.();
}

/**
 * Registers a proven-refreshable cache shedder with the single native memory-pressure owner.
 *
 * Native-only: on `Platform.OS === 'web'`, this is a strict no-op that attaches zero listeners.
 * On iOS/Android, the first registration attaches one `AppState` `memoryWarning` listener and
 * one shared `subscribeAppStateChange` (`background`) listener, detaching both when the last
 * registration unsubscribes.
 */
export function registerNativeMemoryPressureShedder(shedder: NativeMemoryPressureShedder): () => void {
    if (!isNativePlatform()) {
        return () => {};
    }
    const token = Symbol(shedder.id);
    registeredShedders.set(token, shedder);
    attachNativeListenersIfNeeded();
    return () => {
        if (!registeredShedders.delete(token)) return;
        detachNativeListenersIfUnused();
    };
}

/**
 * Installs the default native refreshable-cache shedders (`expo-image` decoded memory cache,
 * derived transcript list/turn caches, and the reloadable Mermaid, PDF.js, CodeMirror, TipTap, Xterm, and Stream WebView runtime scripts).
 * Never drops drafts, transcript continuity, scroll position, or user state. No-op on web.
 */
export function installDefaultNativeMemoryPressureShedders(): () => void {
    if (!isNativePlatform()) {
        return () => {};
    }

    const cleanups: Array<() => void> = [
        registerNativeMemoryPressureShedder({
            id: 'expo-image-memory-cache',
            triggers: ['memory_warning', 'background'],
            shed: async () => {
                const { Image } = await import('expo-image');
                await Image?.clearMemoryCache?.();
            },
        }),
        registerNativeMemoryPressureShedder({
            id: 'transcript-derived-items-cache',
            triggers: ['memory_warning', 'background'],
            shed: async (reason) => {
                const [{ clearTranscriptDerivedItemsCache }, { getSessionSurfaceVisibilitySnapshot }] = await Promise.all([
                    import('@/components/sessions/transcript/items/derivedItemsCache'),
                    import('@/sync/domains/session/sessionSurfaceVisibility'),
                ]);
                if (reason === 'background') {
                    const visibleIds = new Set(getSessionSurfaceVisibilitySnapshot().visibleSessionIds);
                    clearTranscriptDerivedItemsCache({ keepSessionIds: visibleIds });
                    return;
                }
                clearTranscriptDerivedItemsCache();
            },
        }),
        registerNativeMemoryPressureShedder({
            id: 'mermaid-webview-runtime-script',
            triggers: ['memory_warning', 'background'],
            shed: async () => {
                const { clearLoadedMermaidWebViewRuntime } = await import('@/components/markdown/mermaidWebViewRuntime');
                clearLoadedMermaidWebViewRuntime();
            },
        }),
        registerNativeMemoryPressureShedder({
            id: 'pdfjs-webview-runtime-script',
            triggers: ['memory_warning', 'background'],
            shed: async () => {
                const { clearLoadedPdfjsWebViewRuntime } = await import('@/components/ui/media/pdf/pdfjsWebViewRuntime');
                clearLoadedPdfjsWebViewRuntime();
            },
        }),
        registerNativeMemoryPressureShedder({
            id: 'codemirror-webview-runtime-script',
            triggers: ['memory_warning', 'background'],
            shed: async () => {
                const { clearLoadedCodeMirrorWebViewRuntime } = await import('@/components/ui/code/editor/bridge/codemirrorWebViewRuntime');
                clearLoadedCodeMirrorWebViewRuntime();
            },
        }),
        registerNativeMemoryPressureShedder({
            id: 'tiptap-webview-runtime-script',
            triggers: ['memory_warning', 'background'],
            shed: async () => {
                const { clearLoadedTiptapWebViewRuntime } = await import('@/components/ui/markdown/editor/bridge/tiptapWebViewRuntime');
                clearLoadedTiptapWebViewRuntime();
            },
        }),
        registerNativeMemoryPressureShedder({
            id: 'xterm-webview-runtime-script',
            triggers: ['memory_warning', 'background'],
            shed: async () => {
                const { clearLoadedXtermWebViewRuntime } = await import('@/components/terminal/xterm/webview/xtermWebViewRuntime');
                clearLoadedXtermWebViewRuntime();
            },
        }),
        registerNativeMemoryPressureShedder({
            id: 'stream-webview-runtime-script',
            triggers: ['memory_warning', 'background'],
            shed: async () => {
                const { clearLoadedStreamWebViewSource } = await import('@/components/stream/renderers/webview/html');
                clearLoadedStreamWebViewSource();
            },
        }),
    ];

    let disposed = false;
    return () => {
        if (disposed) return;
        disposed = true;
        for (const cleanup of cleanups) {
            cleanup();
        }
    };
}
