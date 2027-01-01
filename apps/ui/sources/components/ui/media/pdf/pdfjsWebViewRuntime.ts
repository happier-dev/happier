import { readBundledAssetBytes } from '@/utils/assets/readBundledAssetBytes';
import { requirePdfjsWebViewBundleAsset } from './pdfjsWebViewBundle.generated';

let loaded: string | undefined;
let pending: Promise<string> | null = null;

/** The injected PDF.js runtime script once a PDF has read it, so later PDFs mount at once. */
export function readLoadedPdfjsWebViewRuntime(): string | undefined {
    return loaded;
}

/**
 * The native PDF WebView's injected runtime script, read from its packaged asset on the first
 * PDF view and shared by every later one. A failed read settles as a rejection and the next open
 * reads again.
 */
export function loadPdfjsWebViewRuntime(): Promise<string> {
    if (loaded !== undefined) return Promise.resolve(loaded);
    pending ??= Promise.resolve()
        .then(() => readBundledAssetBytes(requirePdfjsWebViewBundleAsset()))
        .then((bytes) => {
            loaded = new TextDecoder().decode(bytes);
            return loaded;
        })
        .finally(() => { pending = null; });
    return pending;
}

/** Releases the cached ~1.91 MB runtime script string; a later PDF open reloads it from the packaged asset. */
export function clearLoadedPdfjsWebViewRuntime(): boolean {
    if (loaded === undefined) return false;
    loaded = undefined;
    return true;
}
