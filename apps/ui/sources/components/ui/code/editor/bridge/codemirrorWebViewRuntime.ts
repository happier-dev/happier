import { readBundledAssetBytes } from '@/utils/assets/readBundledAssetBytes';
import { requireCodeMirrorWebViewBundleAsset } from './codemirrorWebViewBundle.generated';

let loaded: string | undefined;
let pending: Promise<string> | null = null;

/** The embedded CodeMirror runtime script once an editor has read it, so later editors mount at once. */
export function readLoadedCodeMirrorWebViewRuntime(): string | undefined {
    return loaded;
}

/**
 * The native CodeMirror WebView's offline runtime script, read from its packaged asset on the first
 * editor open and shared by every later one. A failed read settles as a rejection and the next open
 * reads again (the current editor falls back to CDN ESM).
 */
export function loadCodeMirrorWebViewRuntime(): Promise<string> {
    if (loaded !== undefined) return Promise.resolve(loaded);
    pending ??= Promise.resolve()
        .then(() => readBundledAssetBytes(requireCodeMirrorWebViewBundleAsset()))
        .then((bytes) => {
            loaded = new TextDecoder().decode(bytes);
            return loaded;
        })
        .finally(() => { pending = null; });
    return pending;
}

/** Releases the cached ~1.04 MB runtime script string; a later CodeMirror mount reloads it from the packaged asset. */
export function clearLoadedCodeMirrorWebViewRuntime(): boolean {
    if (loaded === undefined) return false;
    loaded = undefined;
    return true;
}
