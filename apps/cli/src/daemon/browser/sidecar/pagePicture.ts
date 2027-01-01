import {
    BrowserPagePictureInstalledTagsV1Schema,
    type BrowserPagePictureRequestV1,
    type BrowserPagePictureResultV1,
} from '@happier-dev/protocol/browser/control/v1';
import { PAGE_EDITOR_PICTURE_EVENT, pageEditorInstalledTagsExpression } from '@happier-dev/protocol/browser/control/pageEditorPicture';

import { captureCdpViewportPng } from '../context/cdp/source';
import type { BrowserSidecarCdpCommandScope, BrowserSidecarContextCaptureSurface } from './controlAdapter';
import { BrowserSidecarCdpTransportError } from './cdpTransport';
import { navigateFinitePage } from './finitePage';

export type CapturePagePicture = (request: BrowserPagePictureRequestV1, scope?: BrowserSidecarCdpCommandScope) => Promise<BrowserPagePictureResultV1>;

/** The name the page gives itself; without one Chromium answers with its address. */
function pageTitle(history: unknown): string | null {
    if (!history || typeof history !== 'object' || !('entries' in history) || !Array.isArray(history.entries)) return null;
    const entry: unknown = history.entries.at(-1);
    if (!entry || typeof entry !== 'object' || !('title' in entry) || typeof entry.title !== 'string') return null;
    const title = entry.title.trim();
    return title && 'url' in entry && typeof entry.url === 'string' && !entry.url.includes(title) ? title : null;
}

function evaluationValue(response: unknown): unknown {
    if (!response || typeof response !== 'object' || !('result' in response)) return undefined;
    const result = response.result;
    return result && typeof result === 'object' && 'value' in result ? result.value : undefined;
}

function readTags(value: unknown) {
    if (typeof value !== 'string') return undefined;
    try {
        const tags = BrowserPagePictureInstalledTagsV1Schema.safeParse(JSON.parse(value));
        return tags.success ? tags.data : undefined;
    } catch {
        return undefined;
    }
}

function previewObservation(url: string, rules: Extract<BrowserPagePictureRequestV1['pageEditor'], { kind: 'version' }>['rules']) {
    const resources = rules.services.flatMap(service => service.origins.flatMap(origin =>
        (service.answers ?? []).map(answer => new URL(answer.path, origin).href)));
    const crossOrigins = resources.map(resource => new URL(resource).origin)
        .filter(origin => origin !== new URL(url).origin);
    return `(() => {
        if (window !== window.top || location.href !== ${JSON.stringify(url)}) return;
        const resources = new Set(${JSON.stringify([...resources, ...crossOrigins])});
        globalThis.__happierPagePicture = new Promise(resolve => {
            document.addEventListener(${JSON.stringify(PAGE_EDITOR_PICTURE_EVENT)}, event => resolve(event.detail === 'shown'), { once: true });
            document.addEventListener('securitypolicyviolation', event => {
                if (event.disposition !== 'enforce') return;
                const loaderBlocked = Array.from(document.querySelectorAll('script[src][data-versions-url]'), tag => tag.src)
                    .some(src => src === event.blockedURI || new URL(src).origin === event.blockedURI);
                if (loaderBlocked || resources.has(event.blockedURI)) resolve(false);
            });
        });
    })()`;
}

export async function captureFinitePagePicture(
    context: BrowserSidecarContextCaptureSurface,
    { url, pageEditor }: BrowserPagePictureRequestV1,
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
        await transport.dispatchPageCommand({ ...page, ...scope, method: 'Emulation.setScrollbarsHidden', params: { hidden: true } });
        const evaluate = async (expression: string, awaitPromise = false) => evaluationValue(await transport.dispatchPageCommand({
            ...page, ...scope, method: 'Runtime.evaluate', params: { expression, awaitPromise, returnByValue: true },
        }));
        if (pageEditor?.kind === 'version') {
            await transport.dispatchPageCommand({
                ...page, ...scope, method: 'Page.addScriptToEvaluateOnNewDocument',
                params: { source: previewObservation(new URL(url).href, pageEditor.rules) },
            });
        }
        const readiness = await navigateFinitePage(context, page, url, scope, true);
        if (readiness !== 'loaded') return { ok: false, errorCode: readiness };
        if (pageEditor?.kind === 'version' && await evaluate('globalThis.__happierPagePicture', true) !== true) {
            return { ok: false, errorCode: 'page_preview_unavailable' };
        }
        const installedTags = pageEditor?.kind === 'tags' ? readTags(await evaluate(pageEditorInstalledTagsExpression)) : undefined;
        const pngBase64 = await captureCdpViewportPng(transport, page, scope);
        const title = pageTitle(await transport.dispatchPageCommand({ ...page, ...scope, method: 'Page.getNavigationHistory' }));
        return pngBase64
            ? { ok: true, pngBase64, title, ...(installedTags ? { installedTags } : {}) }
            : { ok: false, errorCode: 'capture_failed' };
    } catch (error) {
        return { ok: false, errorCode: scope?.signal?.aborted ? 'cancelled'
            : error instanceof BrowserSidecarCdpTransportError ? error.code : 'capture_failed' };
    }
}
