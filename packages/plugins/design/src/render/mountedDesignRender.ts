import { encodeBase64 } from '@happier-dev/plugin-sdk/protocol';
import { collectDesignGeometry, collectFixedRenderStyles } from '@happier-dev/plugin-sdk/ui/client';
import { PLUGIN_UI_MOUNTED_RENDER_TRANSPORT_KEY } from '@happier-dev/plugin-sdk/ui/client';
import {
    HostedMountedRenderHostMessageV1Schema,
    mountedRenderMethodV1,
    type MountedRenderGuestTransport,
    type MountedRenderRequestV1,
    type MountedRenderResponseV1,
    type RenderTargetV1,
} from '@happier-dev/plugin-sdk/ui/client';

import { DesignWorkV1Schema, type DesignWorkV1 } from '../artifacts/designWorkV1.js';
import type { DesignBreakpointProjection } from '../artifacts/designSystemV1.js';
import type { DesignPackageAssetV1, DesignPackageFontFaceV1 } from '../artifacts/designPackageV1.js';
import { inspectDesignParameterBindings } from '../artifacts/designParameters.js';
import { serializeDesignAttributes } from '../artifacts/designCode.js';
import type { DesignMarkupStroke } from '../ui/editor/designEditorParts.js';
import { compileDesignRenderSvg } from './compileDesignRenderDocument.js';
import { attachDesignFrameRenderer, type DesignFontFace, type DesignFrameRendererOptions, type DesignRenderInput } from './renderDesignFrame.js';
import { resolveDesignRenderScene } from './resolveDesignRenderScene.js';

const stale = { v: 1, status: 'unavailable', reason: 'stale_renderer' } as const;
const unavailable = { v: 1, status: 'unavailable', reason: 'capture_unavailable' } as const;
type OpenedDesignMedia = Readonly<{
    resolveAsset: (assetId: string) => string | null;
    fonts: readonly DesignFontFace[];
    assets: ReadonlyMap<string, DesignPackageAssetV1>;
    fontFaces: readonly DesignPackageFontFaceV1[];
}>;

export async function rasterizeMountedDesignFrame(
    document: Document,
    scene: Parameters<typeof compileDesignRenderSvg>[0],
    options: Readonly<{ scale: number; mime: 'image/png' | 'image/jpeg'; transparent?: boolean; quality?: number; signal?: AbortSignal }>,
): Promise<Blob> {
    const frame = options.transparent ? {
        ...scene.frame,
        styles: Object.fromEntries(Object.entries(scene.frame.styles).filter(([key]) => key !== 'background' && !key.startsWith('background-'))),
    } : scene.frame;
    const svg = compileDesignRenderSvg({ ...scene, frame });
    return drawDesignRaster(document, svg, Math.round(scene.viewport.width * options.scale),
        Math.round(scene.viewport.height * options.scale), options.mime, options.transparent, options.signal, options.quality);
}

/** Rasterize the marked canvas area with its intersecting frames, using the existing frame compiler and encoder. */
export async function rasterizeMountedDesignMarkup(document: Document,
    frames: readonly Readonly<{ x: number; y: number; scene: Parameters<typeof compileDesignRenderSvg>[0];
        frameId: string; title: string; frameRevision: number }>[],
    strokes: readonly (DesignMarkupStroke & Readonly<{ color: string }>)[],
): Promise<Readonly<{ blob: Blob; frames: readonly Readonly<{ frameId: string; title: string; frameRevision: number }>[] }>> {
    const points = strokes.flatMap(stroke => stroke.points.map(([x, y]) => ({ x, y, radius: stroke.width * 1.2 })));
    if (!points.length) throw new Error('Draw an area before sending it.');
    const left = Math.floor(Math.min(...points.map(point => point.x - point.radius)));
    const top = Math.floor(Math.min(...points.map(point => point.y - point.radius)));
    const right = Math.ceil(Math.max(...points.map(point => point.x + point.radius)));
    const bottom = Math.ceil(Math.max(...points.map(point => point.y + point.radius)));
    const marked = frames.filter(({ x, y, scene }) => x <= right && x + scene.viewport.width >= left
        && y <= bottom && y + scene.viewport.height >= top);
    const width = right - left;
    const height = bottom - top;
    const content = marked.map(({ x, y, scene }) => compileDesignRenderSvg(scene).replace('<svg ', `<svg x="${x}" y="${y}" `)).join('');
    const marks = strokes.map(stroke => {
        const d = stroke.points.map(([x, y], index) => `${index ? 'L' : 'M'}${x} ${y}`).join('');
        const attributes = { d, fill: 'none', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' };
        return `<path${serializeDesignAttributes({ ...attributes, stroke: '#fff', 'stroke-width': String(stroke.width * 2.4) })}/>`
            + `<path${serializeDesignAttributes({ ...attributes, stroke: stroke.color, 'stroke-width': String(stroke.width) })}/>`;
    }).join('');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${left} ${top} ${width} ${height}">${content}${marks}</svg>`;
    return { blob: await drawDesignRaster(document, svg, width, height, 'image/png'),
        frames: marked.map(({ frameId, title, frameRevision }) => ({ frameId, title, frameRevision })) };
}

/**
 * Draws on the frame's white paper (`DESIGN_FRAME_PAPER`, as the canvas shows it) unless asked for a clear background.
 * Also runs as a standalone function inside the managed Chromium carrier, so it reads nothing outside itself.
 */
async function drawDesignRaster(document: Document, svg: string, width: number, height: number,
    mime: 'image/png' | 'image/jpeg', transparent?: boolean, signal?: AbortSignal, quality?: number): Promise<Blob> {
    const image = document.createElement('img');
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    await image.decode();
    signal?.throwIfAborted();
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const drawing = canvas.getContext('2d');
    if (!drawing) throw new Error('This browser cannot draw the Design frame.');
    if (!transparent) {
        drawing.fillStyle = '#fff';
        drawing.fillRect(0, 0, canvas.width, canvas.height);
    }
    drawing.drawImage(image, 0, 0, canvas.width, canvas.height);
    return new Promise((resolve, reject) => canvas.toBlob(blob => {
        if (blob?.type === mime) resolve(blob);
        else reject(new Error('The browser could not encode the requested image format.'));
    }, mime, quality));
}

/** Compile the same 1× PNG used by mounted capture. The managed carrier transfers its encoded bytes over CDP. */
export function compileDesignRasterExpression(scene: Parameters<typeof compileDesignRenderSvg>[0]): string {
    const { width, height } = scene.viewport;
    const svg = compileDesignRenderSvg(scene);
    return `(${drawDesignRaster.toString()})(document, ${JSON.stringify(svg)}, ${width}, ${height}, "image/png")`
        + '.then(blob => new Promise((resolve, reject) => {'
        + ' const reader = new FileReader();'
        + ' reader.onerror = () => reject(reader.error);'
        + ' reader.onload = () => resolve(reader.result.slice("data:image/png;base64,".length));'
        + ' reader.readAsDataURL(blob);'
        + ' }))';
}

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
    const draft = request.operation.kind === 'screenshot' && request.operation.draftScene !== undefined
        ? DesignWorkV1Schema.safeParse(request.operation.draftScene) : undefined;
    if (draft && !draft.success) return { v: 1, status: 'refused', reason: 'invalid_request' };
    const sceneWork = draft?.data ?? work;
    if (!view || !engine || !view.CSS || (!media && sceneWork.assets.length > 0)) return unavailable;
    const scene = resolveDesignRenderScene(sceneWork, request.target, projection);
    if (!scene.ok) return stale;
    const { frame, viewport, tokens } = scene;
    const operation = request.operation;
    if (operation.kind === 'screenshot') {
        const bitmap = await rasterizeMountedDesignFrame(document, { frame, viewport, tokens: tokens ?? {},
            ...(media ? { assets: media.assets, fontFaces: media.fontFaces } : {}) }, { scale: 1, mime: 'image/png', signal });
        const pngBase64 = encodeBase64(new Uint8Array(await bitmap.arrayBuffer()));
        return { v: 1, status: 'rendered', target: request.target, requesterAccountId: request.requesterAccountId,
            engine, viewport, observation: { kind: 'screenshot', pngBase64 } };
    }
    if (!document.fonts || (media?.fonts.length && typeof FontFace !== 'function')) return unavailable;
    return withMountedDesignFrame(document, {
        frame, ...viewport, ...(tokens ? { tokens } : {}), ...(media ? { fonts: media.fonts } : {}),
    }, signal, async root => {
        await renderResourcesReady(root, document.fonts, signal);
        if (signal.aborted) return stale;
        return {
            v: 1, status: 'rendered', target: request.target, requesterAccountId: request.requesterAccountId,
            engine, viewport, observation: operation.kind === 'lint/geometry' ? {
                ...collectDesignGeometry(root), parameterBindings: inspectDesignParameterBindings(work, frame),
            } : {
                kind: 'styles', observation: collectFixedRenderStyles(document, root, root, operation, document.location.pathname),
            },
        };
    }, media ? { resolveAsset: media.resolveAsset } : undefined);
}

/** Read the frame at its capture size, once its shadow stylesheets are ready. */
export async function withMountedDesignFrame<T>(document: Document, input: DesignRenderInput, signal: AbortSignal,
    read: (root: HTMLElement) => T | Promise<T>, options?: DesignFrameRendererOptions): Promise<T> {
    signal.throwIfAborted();
    const { width, height } = input;
    const holder = document.createElement('div');
    holder.setAttribute('aria-hidden', 'true');
    holder.inert = true;
    Object.assign(holder.style, { position: 'fixed', inset: '0 auto auto -100000px', width: `${width}px`, height: `${height}px` });
    const host = document.createElement('div');
    host.style.width = '100%';
    host.style.height = '100%';
    holder.append(host);
    const renderer = attachDesignFrameRenderer(host, options);
    try {
        document.body.append(holder);
        renderer.render(input);
        await renderer.whenStylesReady(signal);
        return await read(renderer.frameRoot());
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
