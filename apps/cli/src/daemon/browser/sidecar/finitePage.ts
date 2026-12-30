import { waitForChangeOrDeadline } from '../../lifecycle/waitForChangeOrDeadline';
import type { BrowserSidecarCdpCommandScope, BrowserSidecarCdpPageHandle, BrowserSidecarContextCaptureSurface } from './controlAdapter';

export async function navigateFinitePage(
    context: BrowserSidecarContextCaptureSurface,
    page: BrowserSidecarCdpPageHandle,
    url: string,
    scope?: BrowserSidecarCdpCommandScope,
    requireHttpResponse = false,
): Promise<'loaded' | 'cdp_unavailable' | 'navigation_failed' | 'cancelled' | 'process_crashed' | 'cdp_request_timeout'> {
    const { transport, subscribeCdpEvents } = context;
    if (!subscribeCdpEvents || !transport.closed) return 'cdp_unavailable';
    const closed = transport.closed;
    let loaded!: () => void;
    let loader: string | undefined;
    const earlyLoads = new Set<string>();
    const documentStatuses = new Map<string, number>();
    const loadedEvent = new Promise<void>(resolve => { loaded = resolve; });
    const unsubscribe = subscribeCdpEvents(event => {
        if (event.sessionId !== page.sessionId) return;
        const loaderId = event.params?.loaderId;
        if (typeof loaderId !== 'string') return;
        if (event.method === 'Page.lifecycleEvent' && event.params?.name === 'load') {
            if (loader === loaderId) loaded();
            else if (!loader) earlyLoads.add(loaderId);
        }
        if (requireHttpResponse && event.method === 'Network.responseReceived' && event.params?.type === 'Document'
            && (!loader || loaderId === loader)) {
            const response = event.params?.response;
            if (response && typeof response === 'object' && 'status' in response && typeof response.status === 'number') {
                documentStatuses.set(loaderId, response.status);
            }
        }
    });
    try {
        const navigation = await transport.dispatchPageCommand({ ...page, ...scope, method: 'Page.navigate', params: { url } });
        if (!navigation || typeof navigation !== 'object' || !('loaderId' in navigation)
            || typeof navigation.loaderId !== 'string' || 'errorText' in navigation
            || ('isDownload' in navigation && navigation.isDownload === true)) return 'navigation_failed';
        loader = navigation.loaderId;
        if (earlyLoads.has(loader)) loaded();
        let didLoad = false;
        const loadDeadline = requireHttpResponse ? scope?.deadlineMs : undefined;
        const outcome = await waitForChangeOrDeadline({
            signal: scope?.signal,
            remainingMs: loadDeadline === undefined ? undefined : loadDeadline - Date.now(),
            waitForChange: async () => {
                didLoad = await Promise.race([loadedEvent.then(() => true), closed.then(() => false)]);
            },
        });
        if (outcome === 'aborted') return 'cancelled';
        if (outcome === 'deadline') return 'cdp_request_timeout';
        if (!didLoad) return 'process_crashed';
        const status = documentStatuses.get(loader);
        return status !== undefined && status >= 400 ? 'navigation_failed' : 'loaded';
    } finally {
        unsubscribe();
    }
}
