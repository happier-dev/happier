import { readBundledAssetBytes } from '@/utils/assets/readBundledAssetBytes';
import { requireMermaidWebViewBundleAsset } from './mermaidWebViewBundle.generated';

export const MERMAID_WEBVIEW_RENDER_EVENT = 'happier-mermaid-render';

function createMermaidWebViewScript(runtime: string): string {
    // Document-end injection gives the page time to register its listener. Signal it even if runtime setup throws.
    return `
        'use strict';
        try {
            ${runtime}
        } finally {
            document.dispatchEvent(new Event('${MERMAID_WEBVIEW_RENDER_EVENT}'));
        }
        true;
    `;
}

export const MERMAID_WEBVIEW_MISSING_RUNTIME_SCRIPT = createMermaidWebViewScript('');

let loaded: string | undefined;
let pending: Promise<string> | null = null;

/** The injected runtime script once a diagram has read it, so later diagrams mount at once. */
export function readLoadedMermaidWebViewRuntime(): string | undefined {
    return loaded;
}

/**
 * The native Mermaid WebView's injected runtime script, read from its packaged asset on the first
 * diagram and shared by every later one. A failed read settles as a rejection and the next diagram
 * reads again.
 */
export function loadMermaidWebViewRuntime(): Promise<string> {
    if (loaded !== undefined) return Promise.resolve(loaded);
    pending ??= Promise.resolve()
        .then(() => readBundledAssetBytes(requireMermaidWebViewBundleAsset()))
        .then((bytes) => {
            loaded = createMermaidWebViewScript(new TextDecoder().decode(bytes));
            return loaded;
        })
        .finally(() => { pending = null; });
    return pending;
}

/** Releases the cached 2.74 MB runtime script string; a later Mermaid mount reloads it from the packaged asset. */
export function clearLoadedMermaidWebViewRuntime(): boolean {
    if (loaded === undefined) return false;
    loaded = undefined;
    return true;
}
