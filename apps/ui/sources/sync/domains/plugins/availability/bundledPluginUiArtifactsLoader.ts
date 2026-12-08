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

let loadedModule: BundledPluginUiArtifactsModule | null = null;
let loadPromise: Promise<BundledPluginUiArtifactsModule> | null = null;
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

/** Loads the generated bundled plugin UI inventory chunk on demand and caches its module namespace. */
export function loadBundledPluginUiArtifacts(): Promise<BundledPluginUiArtifactsModule> {
    if (loadedModule) return Promise.resolve(loadedModule);
    loadPromise ??= import('./generatedBundledPluginUiArtifacts')
        .then((mod) => {
            loadedModule = mod;
            return mod;
        })
        .catch((error) => {
            loadPromise = null;
            throw error;
        });
    return loadPromise;
}

/** Test boundary: resets cached module state to exercise cold demand-loading paths. */
export function resetLoadedBundledPluginUiArtifactsForTests(): void {
    loadedModule = null;
    loadPromise = null;
}
