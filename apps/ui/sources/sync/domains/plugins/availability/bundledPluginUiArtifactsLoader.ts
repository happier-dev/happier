import {
    isTransientConnectivityError,
    readServerUnreachableModuleLoadCode,
} from '@/sync/runtime/connectivity/transientConnectivityErrors';

import type {
    BundledPluginBrandMark,
    BundledPluginPackagedResource,
    BundledPluginUiAppArtifactInventory,
    PluginHostBundledUiDeclaration,
} from './bundledPluginUiArtifactInventory';

export type BundledPluginUiArtifactsModule = Readonly<{
    BUNDLED_PLUGIN_UI_APP_ARTIFACTS?: BundledPluginUiAppArtifactInventory;
    BUNDLED_PLUGIN_UI_APP_DECLARATIONS?: readonly PluginHostBundledUiDeclaration[];
    BUNDLED_PLUGIN_BRAND_MARKS?: readonly BundledPluginBrandMark[];
    BUNDLED_PLUGIN_PACKAGED_RESOURCES?: readonly BundledPluginPackagedResource[];
}>;

/** Deterministic bundle/declaration load failure that retrying at idle cannot repair. */
export class BundledPluginUiArtifactsLoadError extends Error {
    readonly code = 'bundled_plugin_ui_artifacts_unavailable';
    readonly retryable = false;

    constructor(message: string, options?: { cause?: unknown }) {
        super(message, options);
        this.name = 'BundledPluginUiArtifactsLoadError';
    }
}

export function isTransientBundledPluginUiArtifactsError(error: unknown): boolean {
    if (isTransientConnectivityError(error) || readServerUnreachableModuleLoadCode(error) !== null) {
        return true;
    }
    if (error instanceof Error) {
        if (error.name === 'AsyncRequireError') return true;
        if (error.cause instanceof Error && error.cause.name === 'AsyncRequireError') return true;
    }
    return false;
}

let loadedModule: BundledPluginUiArtifactsModule | null = null;
let loadPromise: Promise<BundledPluginUiArtifactsModule> | null = null;
let terminalLoadError: BundledPluginUiArtifactsLoadError | null = null;
let consumerLoaded = false;

/** Marks that a synchronous reader module has been loaded in this runtime. */
export function markBundledPluginUiArtifactsConsumerLoaded(): void {
    consumerLoaded = true;
}

/** Whether any synchronous reader module has loaded and may read peekLoadedBundledPluginUiArtifacts(). */
export function hasBundledPluginUiArtifactsConsumer(): boolean {
    return consumerLoaded;
}

/** Reads the already-loaded inventory synchronously without pulling the generated chunk into cold-boot entry. */
export function peekLoadedBundledPluginUiArtifacts(): BundledPluginUiArtifactsModule | null {
    return loadedModule;
}

/** Reads a cached deterministic load failure so callers avoid repeated futile network refreshes. */
export function peekBundledPluginUiArtifactsTerminalError(): BundledPluginUiArtifactsLoadError | null {
    return terminalLoadError;
}

/** Records a deterministic non-transient load/declaration defect so demand sync stops retrying at idle. */
export function markBundledPluginUiArtifactsTerminalError(error: unknown): BundledPluginUiArtifactsLoadError {
    if (error instanceof BundledPluginUiArtifactsLoadError) {
        terminalLoadError = error;
        return error;
    }
    const wrapped = new BundledPluginUiArtifactsLoadError(
        error instanceof Error ? error.message : String(error),
        { cause: error },
    );
    terminalLoadError = wrapped;
    return wrapped;
}

/** Loads the generated bundled plugin UI inventory chunk on demand and caches its module namespace. */
export function loadBundledPluginUiArtifacts(): Promise<BundledPluginUiArtifactsModule> {
    if (loadedModule) return Promise.resolve(loadedModule);
    if (terminalLoadError) return Promise.reject(terminalLoadError);
    if (!loadPromise) {
        // An inline rejection handler makes this required dependency optional in Metro.
        const inventory = import('./generatedBundledPluginUiArtifacts');
        loadPromise = inventory
            .then((mod) => {
                loadedModule = mod;
                terminalLoadError = null;
                return mod;
            })
            .catch((error) => {
                loadPromise = null;
                if (!isTransientBundledPluginUiArtifactsError(error)) {
                    throw markBundledPluginUiArtifactsTerminalError(error);
                }
                throw error;
            });
    }
    return loadPromise;
}

/** Test boundary: resets cached module state to exercise cold demand-loading paths. */
export function resetLoadedBundledPluginUiArtifactsForTests(): void {
    loadedModule = null;
    loadPromise = null;
    terminalLoadError = null;
}
