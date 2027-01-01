import {
    ImageMarksDocumentV1Schema,
    type ImageMarksDocumentV1,
    type ImageRectV1,
    ImagePointV1Schema,
} from '@happier-dev/protocol/sessions/media/imageMarksV1';
import type { ComputerNativeGeometryV1 } from '@happier-dev/protocol/computer/v1';
import type {
    DesktopOverlayInvoke,
    DesktopOverlayOwnerPort,
    DesktopOverlayPort,
    VoiceVisualComputerBinding,
    VoiceVisualComputerFrameSubscription,
    VoiceVisualGuidanceMode,
    VoiceVisualGuidancePresentationResult,
    VoiceVisualGuidancePresentationSource,
    VoiceVisualGuidanceRenderer,
    VoiceVisualGuidanceResult,
    VoiceVisualGuidanceSource,
    VoiceVisualOverlayPresentation,
} from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

import { acknowledgeDesktopGuidancePaint } from './desktopGuidance.js';
import { recordComputerPicturePoint } from './computerSharing.js';
import { readHeldRegion, subscribeComputerRegionChanges } from './watch.js';

type OpenGuidance = (source: VoiceVisualGuidanceSource, options: VoiceVisualOverlayPresentation) => Promise<VoiceVisualGuidanceResult>;
type Snapshot = Pick<VoiceVisualGuidanceRenderer, 'pictureKey' | 'mode' | 'assistantDocument' | 'personDocument'>;
type Shown = Extract<VoiceVisualGuidanceResult, { ok: true }>;
type PaintResult = { ok: true } | { ok: false; error: unknown };

export type ComputerGuidancePicturePort = Readonly<{
    primaryDisplayHeight: number;
    read(): Readonly<{ up: boolean; nativeGeometry?: ComputerNativeGeometryV1 }> | null;
    subscribe(listener: () => void): () => void;
    subscribeFrames(...args: [...Parameters<VoiceVisualComputerFrameSubscription>, heldUri: string]): () => void;
    readGuidanceBounds(document: ImageMarksDocumentV1): ImageRectV1 | undefined;
}>;

/** Project an admitted picture onto its native target while the coordinate transform still matches. */
export function createComputerDesktopGuidanceSource(
    binding: VoiceVisualComputerBinding,
    picture: ComputerGuidancePicturePort,
    signal: AbortSignal,
    makeMarkId: () => string,
): VoiceVisualGuidancePresentationSource | null {
    const held = binding.marks.read()?.picture;
    const capture = held?.geometry;
    const heldUri = held?.uri;
    const first = picture.read();
    const transform = first?.nativeGeometry;
    const primaryHeight = picture.primaryDisplayHeight;
    if (!held || !capture || !first?.up || !transform || transform.kind !== binding.source.target.kind
        || (transform.kind === 'window' && !heldUri)
        || capture.nativeWidth !== transform.bounds.width || capture.nativeHeight !== transform.bounds.height
        || capture.crop.x !== 0 || capture.crop.y !== 0
        || capture.crop.width !== capture.nativeWidth || capture.crop.height !== capture.nativeHeight
        || !Number.isFinite(primaryHeight) || primaryHeight <= 0 || signal.aborted) return null;

    let contentStale = false;
    function read(): VoiceVisualGuidancePresentationSource['initial'] | null {
        const current = picture.read();
        const geometry = current?.nativeGeometry;
        const marks = binding.marks.read();
        if (contentStale || !held || marks?.picture !== held || !transform || !current?.up || !geometry) return null;
        const { x, y, width, height } = geometry.bounds;
        if (geometry.kind !== transform.kind || geometry.scaleFactor !== transform.scaleFactor
            || width !== transform.bounds.width || height !== transform.bounds.height) return null;
        // The Computer capture has a top-left origin. AppKit measures from the bottom.
        return { pictureKey: held.id, bounds: [x, primaryHeight - y - height, width, height],
            assistantDocument: marks.voice, personDocument: marks.person };
    }

    const initial = read();
    if (!initial) return null;
    return {
        initial, signal,
        recordPoint({ pictureKey, point }) {
            if (read()?.pictureKey === pictureKey) recordComputerPicturePoint(binding, pictureKey, point, makeMarkId);
        },
        recordDocument(pictureKey, document) {
            if (read()?.pictureKey === pictureKey) binding.marks.update(held, 'person', document.marks);
        },
        subscribe(receive) {
            let observed: ImageMarksDocumentV1 | undefined;
            let stopFrames: (() => void) | undefined;
            const update = () => {
                const current = read();
                const document = current?.assistantDocument;
                // The DISPLAY relay can include our own panel; window capture isolates its target.
                if (transform.kind === 'window' && document !== observed) {
                    observed = document;
                    stopFrames?.();
                    stopFrames = undefined;
                    const bounds = document && picture.readGuidanceBounds(document);
                    const region = document && bounds && readHeldRegion({ ...document, crop: bounds });
                    if (document && region && heldUri) {
                        stopFrames = subscribeComputerRegionChanges(
                            (onFrame, operation, selectRegion) => picture.subscribeFrames(onFrame, operation, selectRegion, heldUri),
                            { image: document.image, region }, event => {
                                if (event.status === 'observing') return;
                                contentStale = true;
                                void receive(null);
                            }, signal);
                    }
                }
                if (!contentStale) void receive(current);
            };
            const stopPicture = picture.subscribe(update);
            const stopMarks = binding.marks.subscribe(update);
            update();
            return () => {
                stopFrames?.();
                stopPicture();
                stopMarks();
            };
        },
    };
}

export async function presentDesktopGuidance(
    open: OpenGuidance,
    source: VoiceVisualGuidancePresentationSource,
    options: VoiceVisualOverlayPresentation,
    port: DesktopOverlayOwnerPort,
): Promise<VoiceVisualGuidancePresentationResult> {
    let picture: VoiceVisualGuidancePresentationSource['initial'] | null = source.initial;
    let mode: VoiceVisualGuidanceMode = null;
    let connected = false;
    let shown: Shown | undefined;
    let unlisten: (() => void) | undefined;
    let unlistenFocus: (() => void) | undefined;
    let acceptPaint!: (result: PaintResult) => void;
    const paint = new Promise<PaintResult>(resolve => { acceptPaint = resolve; });

    function publish(): Promise<void> {
        if (!connected) return Promise.resolve();
        const snapshot: Snapshot | null = picture ? {
            pictureKey: picture.pictureKey, mode,
            assistantDocument: picture.assistantDocument, personDocument: picture.personDocument,
        } : null;
        return port.send(snapshot);
    }
    function dispose(): void {
        unlisten?.();
        unlistenFocus?.();
    }

    async function annotate(next: VoiceVisualGuidanceMode): Promise<void> {
        if (!shown || !picture || source.signal.aborted) throw { code: 'surface_unavailable' };
        // Finish consumes the gesture before the native call resolves, so a second click cannot point again.
        if (next === null) mode = null;
        await shown.setInput(next === 'draw' ? 'keyboard' : next === 'point' ? 'pointer' : 'pass_through');
        mode = next;
        await publish();
    }

    async function receive(payload: unknown): Promise<void> {
        if (!payload || typeof payload !== 'object' || !('kind' in payload)) return;
        if (payload.kind === 'read') {
            connected = true;
            await publish();
            return;
        }
        if (!picture || source.signal.aborted || !('pictureKey' in payload) || payload.pictureKey !== picture.pictureKey) return;
        if (payload.kind === 'painted') {
            acceptPaint({ ok: true });
            return;
        }
        if (payload.kind === 'paint_failed' && 'error' in payload) {
            acceptPaint({ ok: false, error: payload.error });
            return;
        }
        if (!shown) return;

        if (payload.kind === 'finish' && mode) {
            await annotate(null);
        } else if (payload.kind === 'point' && mode === 'point' && 'point' in payload) {
            const point = ImagePointV1Schema.safeParse(payload.point);
            const { width, height } = picture.personDocument.image;
            if (!point.success || point.data.x < 0 || point.data.x > width || point.data.y < 0 || point.data.y > height) return;
            if (shown.point({ pictureKey: picture.pictureKey, point: point.data })) await annotate(null);
        } else if (payload.kind === 'document' && mode === 'draw' && 'document' in payload) {
            const document = ImageMarksDocumentV1Schema.safeParse(payload.document);
            if (!document.success || document.data.crop) return;
            const { width, height, scale } = picture.personDocument.image;
            if (document.data.image.width === width && document.data.image.height === height && document.data.image.scale === scale) {
                source.recordDocument(picture.pictureKey, document.data);
            }
        }
    }

    const onFailure = () => { void shown?.close(); };
    try {
        unlisten = await port.listen(payload => { void receive(payload).catch(onFailure); });
        unlistenFocus = await port.onFocusReleased(() => {
            if (!mode) return;
            mode = null;
            void publish().catch(onFailure);
        });
        const result = await open({
            ...source,
            subscribe: update => source.subscribe(async next => {
                const previous = picture;
                picture = next?.pictureKey === source.initial.pictureKey ? next : null;
                if (!picture) {
                    // Retirement must reach the native lifecycle even if the renderer is gone.
                    void publish().catch(() => {});
                    await update(null);
                } else {
                    if (previous?.assistantDocument !== picture.assistantDocument || previous?.personDocument !== picture.personDocument) {
                        await publish().catch(onFailure);
                    }
                    if (picture.bounds.some((value, index) => value !== previous?.bounds[index])) await update(picture);
                }
            }),
        }, { ...options, route: port.route });
        if (!result.ok) {
            dispose();
            return result;
        }
        shown = result;
        const retired = result.done.then(({ cleanupError, ...error }) => {
            picture = null;
            dispose();
            return { ok: false as const, error, ...(cleanupError === undefined ? {} : { cleanupError }) };
        });
        const ready = await Promise.race([paint, retired.then(() => null)]);
        if (!ready || !picture || source.signal.aborted) return await retired;
        if (!ready.ok) {
            const { cleanupError } = await result.close();
            return { ...ready, ...(cleanupError === undefined ? {} : { cleanupError }) };
        }
        return { ok: true, done: result.done, close: result.close, annotate };
    } catch (error) {
        dispose();
        return { ok: false, error };
    }
}

export async function connectDesktopGuidancePresenter(
    port: DesktopOverlayPort,
    invoke: DesktopOverlayInvoke,
    receive: (snapshot: VoiceVisualGuidanceRenderer | null) => void,
): Promise<() => void> {
    let painted = false;
    const unlisten = await port.listen(payload => {
        if (payload === null) {
            receive(null);
            return;
        }
        if (!payload || typeof payload !== 'object' || !('pictureKey' in payload) || typeof payload.pictureKey !== 'string'
            || !('mode' in payload) || (payload.mode !== null && payload.mode !== 'point' && payload.mode !== 'draw')
            || !('assistantDocument' in payload) || !('personDocument' in payload)) return;
        const assistant = ImageMarksDocumentV1Schema.safeParse(payload.assistantDocument);
        const person = ImageMarksDocumentV1Schema.safeParse(payload.personDocument);
        if (!assistant.success || !person.success) return;

        const pictureKey = payload.pictureKey;
        const send = (intent: Record<string, unknown>) => {
            void port.send({ ...intent, pictureKey }).catch(() => receive(null));
        };
        receive({
            pictureKey, mode: payload.mode, assistantDocument: assistant.data, personDocument: person.data,
            painted() {
                if (painted) return;
                painted = true;
                void acknowledgeDesktopGuidancePaint(invoke).then(
                    () => send({ kind: 'painted' }),
                    error => {
                        send({ kind: 'paint_failed', error: error ?? { code: 'surface_unavailable' } });
                        receive(null);
                    },
                );
            },
            finish: () => send({ kind: 'finish' }),
            edit: document => send({ kind: 'document', document }),
            point(client, rect) {
                if (rect.width <= 0 || rect.height <= 0) return;
                const { width, height } = person.data.image;
                send({
                    kind: 'point',
                    point: {
                        x: (client.x - rect.left) * width / rect.width,
                        y: (client.y - rect.top) * height / rect.height,
                    },
                });
            },
        });
    });
    try {
        await port.send({ kind: 'read' });
        return unlisten;
    } catch (error) {
        unlisten();
        throw error;
    }
}
