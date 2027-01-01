import { readBundledAssetBytes } from '@/utils/assets/readBundledAssetBytes';
import { requireXtermWebViewBundleAsset } from './xtermWebViewAssets.generated';

let loaded: string | undefined;
let pending: Promise<string> | null = null;

/** The embedded Xterm runtime script once a terminal has read it, so later terminals mount at once. */
export function readLoadedXtermWebViewRuntime(): string | undefined {
    return loaded;
}

/**
 * The native Xterm WebView's offline runtime script, read from its packaged asset on the first
 * terminal open and shared by every later one. A failed or empty read settles as a rejection
 * so dev falls back to CDN ESM, production retries/fails closed cleanly, and a later open reads again.
 */
export function loadXtermWebViewRuntime(): Promise<string> {
    if (loaded !== undefined) return Promise.resolve(loaded);
    pending ??= Promise.resolve()
        .then(() => readBundledAssetBytes(requireXtermWebViewBundleAsset()))
        .then((bytes) => {
            const script = new TextDecoder().decode(bytes);
            if (!script.trim()) {
                throw new Error('Xterm WebView runtime asset is empty');
            }
            loaded = script;
            return loaded;
        })
        .finally(() => { pending = null; });
    return pending;
}

/** Releases the cached ~389 KB runtime script string; a later Xterm mount reloads it from the packaged asset. */
export function clearLoadedXtermWebViewRuntime(): boolean {
    if (loaded === undefined) return false;
    loaded = undefined;
    return true;
}
