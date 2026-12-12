import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';

import { RenderGeometryObservationV1Schema } from '@happier-dev/protocol/plugins/ui/mountedRenderV1';
import { collectDesignGeometry } from '@happier-dev/protocol/plugins/ui/collectFixedRenderStyles';
import type { DesignRenderEffects } from '@happier-dev/plugins-design/render-actions';
import { observeCdpDesignStyles } from '../context/cdp/source';
import type { BrowserSidecarCdpCommandScope, BrowserSidecarCdpControlTransport, BrowserSidecarContextCaptureSurface } from './controlAdapter';

/** Inert, self-contained document compiled from one already-authorized Artifact snapshot. */
export type FiniteRenderFrame = Parameters<DesignRenderEffects['render']>[0][number];
export type FiniteRenderResult = Awaited<ReturnType<DesignRenderEffects['render']>>;
type FiniteRenderObservation = Extract<FiniteRenderResult, { ok: true }>['observations'][number];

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
        const observations: FiniteRenderObservation[] = [];
        // The asynchronous canvas encoder runs in the blank page. The sandboxed
        // Style/PDF document disables the callbacks it needs after navigation.
        for (const [index, frame] of frames.entries()) {
            if (!('rasterExpression' in frame)) continue;
            const encoded = await command('Runtime.evaluate', {
                expression: frame.rasterExpression, awaitPromise: true, returnByValue: true,
            });
            const pngBase64 = encoded && typeof encoded === 'object' && 'result' in encoded
                && encoded.result && typeof encoded.result === 'object' && 'value' in encoded.result
                ? encoded.result.value : undefined;
            if (typeof pngBase64 !== 'string' || !pngBase64) return { ok: false, errorCode: 'capture_failed' };
            observations[index] = { kind: 'screenshot', pngBase64 };
        }
        if (frames.every(frame => 'rasterExpression' in frame)) return { ok: true, observations };

        await command('Page.enable');
        await command('Page.setLifecycleEventsEnabled', { enabled: true });
        for (const [index, frame] of frames.entries()) {
            if ('rasterExpression' in frame) continue;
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
                observations[index] = { kind: 'styles', observation: await observeCdpDesignStyles(transport, page, frame.operation, scope) };
            } else if (frame.operation.kind === 'lint/geometry') {
                const measured = await command('Runtime.evaluate', {
                    expression: `(${collectDesignGeometry.toString()})(document.querySelector('[data-sc-finite-host]').shadowRoot.querySelector('[data-sc-frame]'))`,
                    returnByValue: true,
                });
                const geometry = RenderGeometryObservationV1Schema.safeParse(
                    measured && typeof measured === 'object' && 'result' in measured
                        && measured.result && typeof measured.result === 'object' && 'value' in measured.result
                        ? measured.result.value : undefined,
                );
                if (!geometry.success) return { ok: false, errorCode: 'invalid_render_response' };
                observations[index] = geometry.data;
            } else if (frame.operation.kind === 'pdf') {
                const pdf = await command('Page.printToPDF', {
                    paperWidth: frame.viewport.width / 96, paperHeight: frame.viewport.height / 96, printBackground: true,
                    marginTop: 0, marginRight: 0, marginBottom: 0, marginLeft: 0,
                    ...(frame.operation.allPages ? { preferCSSPageSize: true } : { pageRanges: '1' }),
                });
                if (!pdf || typeof pdf !== 'object' || !('data' in pdf) || typeof pdf.data !== 'string' || !pdf.data) {
                    return { ok: false, errorCode: 'capture_failed' };
                }
                observations[index] = { kind: 'pdf', pdfBase64: pdf.data };
            }
        }
        return { ok: true, observations };
    });
}
