import { readBundledAssetBytes } from '@/utils/assets/readBundledAssetBytes';
import { requireTiptapWebViewBundleAsset } from './tiptapWebViewBundle.generated';

let loaded: string | undefined;
let pending: Promise<string> | null = null;

/** The embedded TipTap runtime script once an editor has read it, so later editors mount at once. */
export function readLoadedTiptapWebViewRuntime(): string | undefined {
    return loaded;
}

/**
 * The native TipTap WebView's offline runtime script, read from its packaged asset on the first
 * rich-markdown open and shared by every later one. A failed or empty read settles as a rejection
 * so the surface fails closed to raw mode (D9, no CDN fallback) and a later open reads again.
 */
export function loadTiptapWebViewRuntime(): Promise<string> {
    if (loaded !== undefined) return Promise.resolve(loaded);
    pending ??= Promise.resolve()
        .then(() => readBundledAssetBytes(requireTiptapWebViewBundleAsset()))
        .then((bytes) => {
            const script = new TextDecoder().decode(bytes);
            if (!script.trim()) {
                throw new Error('TipTap WebView runtime asset is empty');
            }
            loaded = script;
            return loaded;
        })
        .finally(() => { pending = null; });
    return pending;
}

/** Releases the cached ~475 KB runtime script string; a later TipTap mount reloads it from the packaged asset. */
export function clearLoadedTiptapWebViewRuntime(): boolean {
    if (loaded === undefined) return false;
    loaded = undefined;
    return true;
}
