import { readBundledAssetBytes } from '@/utils/assets/readBundledAssetBytes';
import { requireStreamWebViewBundleAsset } from './bundle.generated';

export const STREAM_WEBVIEW_BASE_URL = 'https://localhost';

export type StreamWebViewSource = Readonly<{
    baseUrl: string;
    html: string;
}>;

let loadedSource: StreamWebViewSource | undefined;
let pendingSource: Promise<StreamWebViewSource> | null = null;

export function buildStreamWebViewHtml(bundleScript: string): string {
    return `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body,#root{margin:0;width:100%;height:100%;overflow:hidden;background:transparent}</style></head><body><div id="root"></div><script>${bundleScript.replace(/<\/script/giu, '<\\/script')}</script></body></html>`;
}

/** Returns the cached Stream WebView HTML source once a live stream has loaded its packaged asset. */
export function readLoadedStreamWebViewSource(): StreamWebViewSource | undefined {
    return loadedSource;
}

/**
 * Loads the native Stream WebView runtime from its packaged asset on the first AVCC stream
 * and shares the built HTML source with later views. A failed read settles as a rejection
 * and the next mount reads again.
 */
export function loadStreamWebViewSource(): Promise<StreamWebViewSource> {
    if (loadedSource !== undefined) return Promise.resolve(loadedSource);
    pendingSource ??= Promise.resolve()
        .then(() => readBundledAssetBytes(requireStreamWebViewBundleAsset()))
        .then((bytes) => {
            const script = new TextDecoder().decode(bytes);
            loadedSource = Object.freeze({
                baseUrl: STREAM_WEBVIEW_BASE_URL,
                html: buildStreamWebViewHtml(script),
            });
            return loadedSource;
        })
        .finally(() => { pendingSource = null; });
    return pendingSource;
}

/** Releases the cached Stream WebView HTML source; a later AVCC stream reloads it from the packaged asset. */
export function clearLoadedStreamWebViewSource(): boolean {
    if (loadedSource === undefined) return false;
    loadedSource = undefined;
    return true;
}
