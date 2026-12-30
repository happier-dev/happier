import type { BrowserPagePictureResultV1 } from '@happier-dev/protocol/browser/control/v1';

import { captureCdpViewportPng } from '../context/cdp/source';
import type { BrowserSidecarCdpCommandScope, BrowserSidecarContextCaptureSurface } from './controlAdapter';
import { BrowserSidecarCdpTransportError } from './cdpTransport';
import { navigateFinitePage } from './finitePage';

export type CapturePagePicture = (url: string, scope?: BrowserSidecarCdpCommandScope) => Promise<BrowserPagePictureResultV1>;

/** The name the page gives itself; without one Chromium answers with its address. */
function pageTitle(history: unknown): string | null {
    if (!history || typeof history !== 'object' || !('entries' in history) || !Array.isArray(history.entries)) return null;
    const entry: unknown = history.entries.at(-1);
    if (!entry || typeof entry !== 'object' || !('title' in entry) || typeof entry.title !== 'string') return null;
    const title = entry.title.trim();
    return title && 'url' in entry && typeof entry.url === 'string' && !entry.url.includes(title) ? title : null;
}

export async function captureFinitePagePicture(
    context: BrowserSidecarContextCaptureSurface,
    url: string,
    scope?: BrowserSidecarCdpCommandScope,
): Promise<BrowserPagePictureResultV1> {
    const { transport } = context;
    if (!transport.dispatchBrowserCommand || !transport.openPage) return { ok: false, errorCode: 'cdp_unavailable' };
    try {
        // The fresh engine's on-disk profile hosts only Chromium. Site data stays in this private context.
        const created = await transport.dispatchBrowserCommand({
            ...scope, method: 'Target.createBrowserContext', params: { disposeOnDetach: true },
        });
        const browserContextId = created && typeof created === 'object' && 'browserContextId' in created
            ? created.browserContextId : null;
        if (typeof browserContextId !== 'string' || !browserContextId) return { ok: false, errorCode: 'cdp_malformed_response' };
        await transport.dispatchBrowserCommand({
            ...scope, method: 'Browser.setDownloadBehavior', params: { browserContextId, behavior: 'deny' },
        });
        const page = await transport.openPage({ ...scope, url: 'about:blank', focus: true, browserContextId });
        await transport.dispatchPageCommand({ ...page, ...scope, method: 'Page.enable' });
        await transport.dispatchPageCommand({ ...page, ...scope, method: 'Page.setLifecycleEventsEnabled', params: { enabled: true } });
        await transport.dispatchPageCommand({ ...page, ...scope, method: 'Network.enable' });
        const readiness = await navigateFinitePage(context, page, url, scope, true);
        if (readiness !== 'loaded') return { ok: false, errorCode: readiness };
        const pngBase64 = await captureCdpViewportPng(transport, page, scope);
        const title = pageTitle(await transport.dispatchPageCommand({ ...page, ...scope, method: 'Page.getNavigationHistory' }));
        return pngBase64 ? { ok: true, pngBase64, title } : { ok: false, errorCode: 'capture_failed' };
    } catch (error) {
        return { ok: false, errorCode: scope?.signal?.aborted ? 'cancelled'
            : error instanceof BrowserSidecarCdpTransportError ? error.code : 'capture_failed' };
    }
}
