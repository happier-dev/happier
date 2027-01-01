import localeAssetPaths from './localeAssetPaths.cjs';

/** Prepared outputs are regenerated before Expo reads live or captured source. */
export const SOURCE_UI_ASSET_OUTPUT_PATHS = Object.freeze({
    locales: localeAssetPaths.LOCALE_MAP_OUTPUT_PATHS.native,
    localesWeb: localeAssetPaths.LOCALE_MAP_OUTPUT_PATHS.web,
    shiki: 'sources/components/ui/code/highlighting/shiki/generatedShikiGrammarAssets.js',
    designIllustrations: 'sources/registries/designIllustrationsAsset.generated.js',
    // Git-ignored compiler outputs of UI sources: a checkout copy can come from
    // another lane's uncommitted edit, so they are prepared like the others.
    atmosphereWorklet: 'sources/components/atmosphere/backdropWorkletCore.generated.js',
    atmosphereWorker: 'public/happier-atmosphere-worker.js',
    nativeGlyphTypeface: 'sources/components/atmosphere/glyph/glyphTypeface.generated.js',
    cryptoWorker: 'public/happier-crypto-worker.js',
    passwordKdfWorker: 'public/happier-password-kdf-worker.js',
    shikiWorker: 'public/happier-shiki-worker.js',
});

export const SOURCE_UI_ASSET_RECORD_FILENAME = 'source-assets.json';

export function isPierreWorkerAssetFile(name) {
    return /^pierre-diff-worker(?:-wasm)?(?:\.\d+\.\d+\.\d+(?:-[\da-zA-Z.-]+)?(?:\+[\da-zA-Z.-]+)?)?\.js$/.test(name);
}

export const UI_BROWSER_BUNDLE_PATHS = Object.freeze({
    hostedGuest: 'sources/components/plugins/hostedWeb/guestBootstrap.generated.ts',
    stream: 'sources/components/stream/renderers/webview/bundle.generated.ts',
    pageEditPreview: 'sources/sync/domains/browser/pageEdits/previewBundle.generated.ts',
    artifactViewerLoaders: 'sources/components/artifacts/artifactReadOnlyViewerLoaders.generated.js',
});
