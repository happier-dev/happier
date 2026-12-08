import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';

import type { MountedRenderRequestV1, RenderStyleObservationResultV1 } from '@happier-dev/protocol/plugins/ui/mountedRenderV1';
import { captureCdpViewportPng, observeCdpDesignStyles } from '../context/cdp/source';
import type { BrowserSidecarCdpCommandScope, BrowserSidecarCdpControlTransport, BrowserSidecarContextCaptureSurface } from './controlAdapter';

export type FiniteRenderFrame = Readonly<{
    /** Inert, self-contained document compiled from one already-authorized Artifact snapshot. */
    html: string;
    viewport: Readonly<{ width: number; height: number }>;
    operation: MountedRenderRequestV1['operation'];
}>;

export type FiniteRenderObservation =
    | Readonly<{ kind: 'screenshot'; pngBase64: string }>
    | Readonly<{ kind: 'styles'; observation: RenderStyleObservationResultV1 }>;

export type FiniteRenderResult =
    | Readonly<{ ok: true; observations: readonly FiniteRenderObservation[]; cleanupFailed?: true }>
    | Readonly<{ ok: false; errorCode: string; cleanupFailed?: true }>;

const DOCUMENT_POLICY = [
    "default-src 'none'",
    "style-src 'unsafe-inline'",
    'img-src data:',
    'font-src data:',
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    'sandbox',
].join('; ');

/** Serve only the batch's current compiled document. URLs stay on the private CDP path. */
export async function withFiniteRenderDocument<T>(use: (publish: (html: string) => URL) => Promise<T>): Promise<T> {
    const secret = randomBytes(32).toString('base64url');
    let current: { path: Buffer; html: string } | undefined;
    let sequence = 0;
    let host: string;
    const server = createServer((request, response) => {
        const path = Buffer.from(request.url ?? '');
        response.setHeader('Cache-Control', 'no-store');
        if (request.method !== 'GET' || request.headersDistinct.host?.length !== 1 || request.headers.host !== host
            || !current || path.length !== current.path.length || !timingSafeEqual(path, current.path)) {
            response.writeHead(404).end();
            return;
        }
        response.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Security-Policy': DOCUMENT_POLICY,
            'Referrer-Policy': 'no-referrer',
            'X-Content-Type-Options': 'nosniff',
        });
        response.end(current.html);
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Finite renderer did not bind an IP socket.');
    host = `127.0.0.1:${address.port}`;
    try {
        return await use(html => {
            const path = `/${secret}/${sequence++}`;
            current = { path: Buffer.from(path), html };
            return new URL(`http://${host}${path}`);
        });
    } finally {
        current = undefined;
        const closed = once(server, 'close');
        server.close();
        server.closeAllConnections();
        await closed;
    }
}

/** Render private documents without publishing their URLs as ordinary Browser views or history. */
export async function renderFiniteDocuments(
    context: BrowserSidecarContextCaptureSurface,
    openPage: BrowserSidecarCdpControlTransport['openPage'],
    frames: readonly FiniteRenderFrame[],
    scope?: BrowserSidecarCdpCommandScope,
): Promise<FiniteRenderResult> {
    const { transport } = context;
    const subscribe = context.subscribeCdpEvents;
    if (!subscribe || !transport.closed) return { ok: false, errorCode: 'cdp_unavailable' };
    const closed = transport.closed;
    return withFiniteRenderDocument<FiniteRenderResult>(async publish => {
        const page = await openPage({ ...scope, url: 'about:blank', focus: true });
        const command = (method: string, params?: Record<string, unknown>) => transport.dispatchPageCommand({
            ...page, ...scope, method, params,
        });
        await command('Page.enable');
        await command('Page.setLifecycleEventsEnabled', { enabled: true });

        const observations: FiniteRenderObservation[] = [];
        for (const frame of frames) {
            await command('Emulation.setDeviceMetricsOverride', {
                ...frame.viewport, deviceScaleFactor: 1, mobile: false,
            });
            let loaded!: () => void;
            let loader: string | undefined;
            const completedLoads = new Set<string>();
            const loadedEvent = new Promise<void>(resolve => { loaded = resolve; });
            const unsubscribe = subscribe(event => {
                const loaderId = event.params?.loaderId;
                if (event.sessionId === page.sessionId && event.method === 'Page.lifecycleEvent'
                    && event.params?.name === 'load' && typeof loaderId === 'string') {
                    if (loader === loaderId) loaded();
                    else if (!loader) completedLoads.add(loaderId);
                }
            });
            const cancellation = new AbortController();
            const signal = scope?.signal ? AbortSignal.any([scope.signal, cancellation.signal]) : cancellation.signal;
            const cancelled = once(signal, 'abort').then(() => null);
            try {
                const navigation = await command('Page.navigate', { url: publish(frame.html).href });
                if (!navigation || typeof navigation !== 'object' || !('loaderId' in navigation)
                    || typeof navigation.loaderId !== 'string' || 'errorText' in navigation) {
                    return { ok: false, errorCode: 'navigation_failed' };
                }
                loader = navigation.loaderId;
                if (completedLoads.has(loader)) loaded();
                const ready = await Promise.race([loadedEvent.then(() => true), cancelled, closed.then(() => null)]);
                if (!ready) return { ok: false, errorCode: signal.aborted ? 'cancelled' : 'process_crashed' };
            } finally {
                unsubscribe();
                cancellation.abort();
            }
            await command('Runtime.evaluate', { expression: 'document.fonts.ready.then(() => true)', awaitPromise: true });
            if (frame.operation.kind === 'styles') {
                observations.push({ kind: 'styles', observation: await observeCdpDesignStyles(transport, page, frame.operation, scope) });
            } else {
                const pngBase64 = await captureCdpViewportPng(transport, page, scope);
                if (!pngBase64) return { ok: false, errorCode: 'capture_failed' };
                observations.push({ kind: 'screenshot', pngBase64 });
            }
        }
        return { ok: true, observations };
    });
}
