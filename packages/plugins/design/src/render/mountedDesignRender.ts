import { collectFixedRenderStyles } from '@happier-dev/protocol/plugins/ui/collectFixedRenderStyles';
import { PLUGIN_UI_MOUNTED_RENDER_TRANSPORT_KEY } from '@happier-dev/protocol/plugins/ui/mountedRenderBridgeKindV1';
import {
    HostedMountedRenderHostMessageV1Schema,
    mountedRenderMethodV1,
    type MountedRenderGuestTransport,
    type MountedRenderRequestV1,
    type MountedRenderResponseV1,
    type RenderTargetV1,
} from '@happier-dev/protocol/plugins/ui/mountedRenderV1';

import type { DesignWorkV1 } from '../artifacts/designWorkV1.js';
import type { DesignBreakpointProjection } from '../artifacts/designSystemV1.js';
import type { DesignPackageAssetV1, DesignPackageFontFaceV1 } from '../artifacts/designPackageV1.js';
import { compileDesignRenderSvg } from './compileDesignRenderDocument.js';
import { attachDesignFrameRenderer, type DesignFontFace } from './renderDesignFrame.js';
import { resolveDesignRenderScene } from './resolveDesignRenderScene.js';

const stale = { v: 1, status: 'unavailable', reason: 'stale_renderer' } as const;
const unavailable = { v: 1, status: 'unavailable', reason: 'capture_unavailable' } as const;
type OpenedDesignMedia = Readonly<{
    resolveAsset: (assetId: string) => string | null;
    fonts: readonly DesignFontFace[];
    assets: ReadonlyMap<string, DesignPackageAssetV1>;
    fontFaces: readonly DesignPackageFontFaceV1[];
}>;

function renderEngine(userAgent: string): 'chromium' | 'webkit' | 'gecko' | undefined {
    if (/Firefox\//u.test(userAgent)) return 'gecko';
    if (/Chrom(?:e|ium)\//u.test(userAgent)) return 'chromium';
    if (/AppleWebKit\//u.test(userAgent)) return 'webkit';
}

function renderResourcesReady(root: HTMLElement, fonts: FontFaceSet, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.resolve();
    const images = root.querySelectorAll<HTMLImageElement>('img[src]');
    if (fonts.status === 'loaded' && images.length === 0) return Promise.resolve();
    const loaded = Promise.all([fonts.ready, ...Array.from(images, image => image.decode())]);
    return new Promise((resolve, reject) => {
        const abort = () => resolve();
        signal.addEventListener('abort', abort, { once: true });
        void loaded.then(() => {
            signal.removeEventListener('abort', abort);
            resolve();
        }, error => {
            signal.removeEventListener('abort', abort);
            reject(error);
        });
    });
}

/** Observes the same committed scene in its own viewport, independent of canvas pan, zoom and gestures. */
async function observeMountedDesign(
    document: Document,
    work: DesignWorkV1,
    request: MountedRenderRequestV1,
    signal: AbortSignal,
    media?: OpenedDesignMedia,
    projection?: DesignBreakpointProjection,
): Promise<MountedRenderResponseV1> {
    const view = document.defaultView;
    const engine = view && renderEngine(view.navigator.userAgent);
    if (!view || !engine || !view.CSS || (!media && work.assets.length > 0)) return unavailable;
    const scene = resolveDesignRenderScene(work, request.target, projection);
    if (!scene.ok) return stale;
    const { frame, viewport, tokens } = scene;
    if (request.operation.kind === 'screenshot') {
        const image = document.createElement('img');
        if (typeof image.decode !== 'function') return unavailable;
        const svg = compileDesignRenderSvg({ frame, viewport, tokens: tokens ?? {},
            ...(media ? { assets: media.assets, fontFaces: media.fontFaces } : {}) });
        image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
        await image.decode();
        if (signal.aborted) return stale;
        const canvas = document.createElement('canvas');
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        const drawing = canvas.getContext('2d');
        if (!drawing) return unavailable;
        drawing.drawImage(image, 0, 0);
        const bitmap = canvas.toDataURL('image/png');
        const prefix = 'data:image/png;base64,';
        if (!bitmap.startsWith(prefix) || bitmap.length === prefix.length) return unavailable;
        return { v: 1, status: 'rendered', target: request.target, requesterAccountId: request.requesterAccountId,
            engine, viewport, observation: { kind: 'screenshot', pngBase64: bitmap.slice(prefix.length) } };
    }
    if (!document.fonts || (media?.fonts.length && typeof FontFace !== 'function')) return unavailable;
    const holder = document.createElement('div');
    holder.setAttribute('aria-hidden', 'true');
    holder.inert = true;
    Object.assign(holder.style, { position: 'fixed', inset: '0 auto auto -100000px', width: `${viewport.width}px`, height: `${viewport.height}px` });
    const host = document.createElement('div');
    host.style.width = '100%';
    host.style.height = '100%';
    holder.append(host);
    document.body.append(holder);
    const renderer = attachDesignFrameRenderer(host, media ? { resolveAsset: media.resolveAsset } : {});
    try {
        renderer.render({ frame, ...viewport, ...(tokens ? { tokens } : {}), ...(media ? { fonts: media.fonts } : {}) });
        const root = renderer.frameRoot();
        await renderResourcesReady(root, document.fonts, signal);
        if (signal.aborted) return stale;
        return {
            v: 1, status: 'rendered', target: request.target, requesterAccountId: request.requesterAccountId,
            engine, viewport, observation: {
                kind: 'styles', observation: collectFixedRenderStyles(document, root, root, request.operation, document.location.pathname),
            },
        };
    } finally {
        renderer.dispose();
        holder.remove();
    }
}

export function connectMountedDesignRender(input: Readonly<{
    context: object;
    document: Document;
    requesterAccountId: string;
    signal: AbortSignal;
}>) {
    // Installed-host-only capability. The public RenderContext has no generic
    // messaging or access to the underlying nonce, socket, or Account credentials.
    const transport: MountedRenderGuestTransport | undefined = Reflect.get(input.context, PLUGIN_UI_MOUNTED_RENDER_TRANSPORT_KEY);
    if (!transport || input.signal.aborted) return;
    let active: Readonly<{ work: DesignWorkV1; methods: ReadonlySet<string>; media: OpenedDesignMedia | undefined;
        projection: DesignBreakpointProjection | undefined }> | undefined;
    const pending = new Map<string, { method: string; controller: AbortController }>();

    function cancel(requestId: string) {
        const capture = pending.get(requestId);
        pending.delete(requestId);
        capture?.controller.abort();
    }

    function retire() {
        if (!active) return;
        active = undefined;
        for (const requestId of pending.keys()) cancel(requestId);
        transport!.send({ kind: 'retired' });
    }

    const unsubscribe = transport.subscribe(raw => {
        const parsed = HostedMountedRenderHostMessageV1Schema.safeParse(raw);
        if (!parsed.success) return;
        const message = parsed.data;
        if (message.kind === 'cancel') {
            cancel(message.requestId);
            return;
        }
        const { request, requestId } = message;
        if (request.requesterAccountId !== input.requesterAccountId) {
            transport.send({ kind: 'result', requestId, response: { v: 1, status: 'refused', reason: 'requester_mismatch' } });
            return;
        }
        const method = mountedRenderMethodV1(request);
        if (!active?.methods.has(method)) {
            transport.send({ kind: 'result', requestId, response: stale });
            return;
        }
        const capture = { method, controller: new AbortController() };
        pending.set(requestId, capture);
        const sendResult = (response: MountedRenderResponseV1) => {
            if (pending.get(requestId) !== capture) return;
            pending.delete(requestId);
            transport.send({ kind: 'result', requestId, response });
        };
        void observeMountedDesign(input.document, active.work, request, capture.controller.signal, active.media, active.projection)
            .then(sendResult, () => sendResult(unavailable));
    });
    function dispose() {
        input.signal.removeEventListener('abort', dispose);
        retire();
        unsubscribe();
    }
    input.signal.addEventListener('abort', dispose, { once: true });
    return {
        retire,
        dispose,
        publish(work: DesignWorkV1, targets: RenderTargetV1[], media?: OpenedDesignMedia, projection?: DesignBreakpointProjection) {
            if (input.signal.aborted || targets.length === 0) return retire();
            const methods = new Set(targets.map(target => mountedRenderMethodV1({ target, requesterAccountId: input.requesterAccountId })));
            if (active && active.methods.size === methods.size && [...methods].every(method => active?.methods.has(method))) return;
            for (const [requestId, capture] of pending) {
                if (!methods.has(capture.method)) cancel(requestId);
            }
            active = { work, methods, media, projection };
            transport.send({ kind: 'ready', targets });
        },
    };
}
