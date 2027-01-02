import { createElement, useLayoutEffect, useSyncExternalStore, type KeyboardEvent, type MouseEvent } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { PptxAsyncEditorApi, PptxAsyncEditorProps, PptxPluginContext, PptxPluginGeometry } from '@betteroffice/pptx-react';
import { canRenderFont } from '@betteroffice/docx/utils';
import type { ShapeSnapshot } from '@betteroffice/pptx';
import { PluginError } from '@happier-dev/plugin-sdk/errors';

import type { OfficePlace } from '../address.js';
import { isInheritedPptxShape, pptxTyping } from '../typing/pptx.js';
import type { CreateOfficeAdapter, OfficeMark, OfficeParts, OfficeRect, OfficeSelection, OfficeTextLook } from './adapter.js';
import { wordStandIns } from './wordFonts.js';

type Place = Extract<OfficePlace, { format: 'pptx' }>;
type Editor = Awaited<ReturnType<PptxAsyncEditorApi['handleAsync']>>;
type Read = Extract<Awaited<ReturnType<Editor['readContent']>>, { ok: true }>;
type Part = { id: string; kind: 'text' | 'picture' | 'shape'; label: string; text?: string; bounds: OfficeRect; look?: OfficeTextLook };
/** One drawn edition. The one before stands until the next is drawn. */
type MountedDeck = { element: HTMLElement; root: Root; api?: PptxAsyncEditorApi; context?: PptxPluginContext<null> };
type OverlayState = { parts: ReadonlyMap<string, Part>; marks: readonly OfficeMark[] };

const stageSelector = '[role="application"]';
/** The engine keeps 20px free around a fitted slide. One of them stays, for the slide's edge. */
const stageMargin = 19;
const overlaySelector = '[data-testid="plugin-overlays"]';
const viewerTabStops = `${stageSelector}, ${stageSelector} textarea, [data-testid="pptx-slide-mirror"]`;
const emuPerCssPixel = 9525;
/** A copied picture is drawn sharper than the slide on the screen. */
const drawingScale = 3;

function screenLook(look: OfficeTextLook, rect: OfficeRect, zoom: number): OfficeTextLook {
    const scale = (value: number | undefined) => value === undefined ? undefined : value * zoom;
    const padding = look.padding;
    return {
        ...look, rect, fontSize: scale(look.fontSize), lineHeight: scale(look.lineHeight),
        padding: padding && { left: scale(padding.left), top: scale(padding.top), right: scale(padding.right), bottom: scale(padding.bottom) },
    };
}

export const createOfficeAdapter: CreateOfficeAdapter = (container, { signal, onMissingFonts }) => {
    let active: MountedDeck | undefined;
    let api: PptxAsyncEditorApi | undefined;
    let edition: AbortController | undefined;
    let labels: string[] = [];
    let shape: number | undefined;
    let thumbnail: OfficeParts['thumbnail'];
    /** Names the typeface the slide is drawn with where the wanted one is missing, for the field that stands on it. */
    let standIn = (family: string, _bold: boolean, _italic: boolean) => family;
    let drawing: OfficeParts['drawing'];
    let current = 0;
    let selected: string | undefined;
    let selection: OfficeSelection | null = null;
    let overlay: OverlayState = { parts: new Map(), marks: [] };
    const partListeners = new Set<(parts: OfficeParts) => void>();
    const selectionListeners = new Set<(selection: OfficeSelection | null) => void>();
    const overlayListeners = new Set<() => void>();
    const listenOverlay = (listener: () => void) => {
        overlayListeners.add(listener);
        return () => { overlayListeners.delete(listener); };
    };
    const readOverlay = () => overlay;

    function updateOverlay(next: Partial<OverlayState>) {
        overlay = { ...overlay, ...next };
        for (const listener of overlayListeners) listener();
    }

    function bounds(geometry: PptxPluginGeometry, part: Part) {
        return geometry.getShapeRect(part.id) ?? geometry.toOverlayRect({ space: 'slide-px', rect: part.bounds });
    }

    function relativeRect(part: Part) {
        const geometry = active?.context?.geometry;
        const rect = geometry?.layout.slide === current + 1 ? bounds(geometry, part) : null;
        const layer = rect && active?.element.querySelector(overlaySelector)?.getBoundingClientRect();
        const frame = layer && container.getBoundingClientRect();
        return rect && layer && frame
            ? { ...rect, x: rect.x + layer.left - frame.left, y: rect.y + layer.top - frame.top }
            : null;
    }

    /** A shape may reach past the slide; what is pointed at ends where the slide does. */
    function onSlide(rect: OfficeRect): OfficeRect {
        const { clientWidth, clientHeight } = container;
        if (rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= clientWidth && rect.y + rect.height <= clientHeight) return rect;
        const x = Math.max(0, rect.x), y = Math.max(0, rect.y);
        return { x, y, width: Math.max(0, Math.min(clientWidth, rect.x + rect.width) - x),
            height: Math.max(0, Math.min(clientHeight, rect.y + rect.height) - y) };
    }

    function select(id?: string) {
        // The edition before can only be looked at while the next one opens.
        selected = api && id;
        const part = selected && overlay.parts.get(selected);
        const rect = part ? relativeRect(part) : null;
        const zoom = active?.context?.geometry?.layout.zoom;
        // With every letter typed the slide is laid out again, and until then nothing on it has a place. What is pointed
        // at stays where it was, or the field somebody types in would go and come back with its caret at the start.
        const before = !rect && part && selection?.place.format === 'pptx'
            && selection.place.slide === current && selection.place.shapeId === part.id ? selection : null;
        const look = part && part.look && rect && zoom !== undefined ? screenLook(part.look, rect, zoom) : before?.look;
        const next: OfficeSelection | null = part ? {
            // The logo of every slide sits in the layout, and people call it the logo.
            kind: part.kind === 'picture' && isInheritedPptxShape(part.id) && /\blogo/i.test(part.label) ? 'logo' : part.kind,
            place: { format: 'pptx', slide: current, shapeId: part.id, ...(part.text ? { text: part.text } : {}) },
            rects: rect ? [onSlide(rect)] : before?.rects ?? [],
            ...(look ? { look } : {}),
            ...(isInheritedPptxShape(part.id) ? { readOnlyReason: 'layout' } : {}),
        } : null;
        if (next === selection) return;
        selection = next;
        for (const listener of selectionListeners) listener(next);
    }

    function Overlay({ mount }: { mount: MountedDeck }) {
        const { parts, marks } = useSyncExternalStore(listenOverlay, readOverlay, readOverlay);
        useLayoutEffect(() => {
            // The input stops for the slide belong to the outer viewer.
            for (const element of mount.element.querySelectorAll<HTMLElement>(viewerTabStops)) element.tabIndex = -1;
        }, [parts, mount]);
        if (mount !== active) return null;
        return createElement('div', {
            style: { position: 'absolute', zIndex: 1, inset: stageMargin, overflow: 'hidden', pointerEvents: 'none' },
        }, [...parts.values()].map(part => {
            const rect = relativeRect(part);
            const mark = marks.find(({ place }) => place.format === 'pptx' && place.slide === current && place.shapeId === part.id);
            return createElement('button', {
                key: part.id,
                type: 'button',
                'aria-label': part.label,
                'data-office-shape': part.id,
                'data-kind': mark?.kind,
                onFocus: () => select(part.id),
                style: {
                    position: 'absolute', top: rect?.y, left: rect?.x, width: rect?.width ?? 0, height: rect?.height ?? 0,
                    pointerEvents: 'none', margin: 0, border: 0, padding: 0, background: 'transparent',
                },
            });
        }));
    }

    function click(event: MouseEvent) {
        if (!event.detail) return;
        event.stopPropagation();
        active?.element.querySelector<HTMLElement>(stageSelector)?.focus({ preventScroll: true });
        const geometry = active?.context?.geometry;
        if (!geometry || geometry.layout.slide !== current + 1) return;
        const hit = geometry.getPositionAtPoint(event.clientX, event.clientY);
        select(hit?.shapeId);
    }

    const editor = () => {
        if (!api) throw new PluginError({ code: 'office_viewer_unavailable' });
        return api;
    };

    const typing = pptxTyping(editor);

    async function readDeck(instance: PptxAsyncEditorApi, slide?: string) {
        const result = await instance.readContent(slide ? { slideIds: [slide] } : undefined);
        if (!result.ok) throw new PluginError({ code: result.failure.code });
        return result;
    }

    async function readParts(instance: PptxAsyncEditorApi, index: number, slideId: string, content: Read) {
        const handle = await instance.handleAsync();
        const layout = await handle.layoutSlide(index);
        const text = new Map(content.stories.filter(story => story.slideId === slideId).map(story => [story.shapeId, story.text]));
        const insets = new Map<string, NonNullable<ShapeSnapshot['textInsets']>>();
        function collectInsets(shapes: readonly ShapeSnapshot[]) {
            for (const shape of shapes) {
                if (shape.textInsets) insets.set(shape.id, shape.textInsets);
                collectInsets(shape.children);
            }
        }
        collectInsets(content.slides.find(slide => slide.id === slideId)?.shapes ?? []);
        const fills = new Map(layout.primitives.flatMap(primitive =>
            primitive.kind === 'shape' && primitive.shapeId && primitive.fill ? [[primitive.shapeId, primitive.fill] as const] : []));
        const css = (value: number | undefined) => value === undefined ? undefined : value / emuPerCssPixel;
        const parts = new Map<string, Part>();
        for (const primitive of layout.primitives) {
            const id = primitive.shapeId;
            if (!id) continue;
            const prior = parts.get(id);
            const words = text.get(id);
            const excerpt = words?.trim().slice(0, 100);
            const kind = primitive.kind === 'image' ? 'picture' : (primitive.kind === 'textBox' || excerpt) ? 'text' : 'shape';
            if (prior && (prior.kind === 'picture' || kind === 'shape')) continue;
            const alt = layout.altText?.[id];
            let look: OfficeTextLook | undefined;
            if (primitive.kind === 'textBox') {
                const line = primitive.lines.find(item => item.runs.length > 0);
                const run = line?.runs.reduce((first, item) => item.start < first.start ? item : first);
                const fill = fills.get(id) ?? layout.background;
                const inset = insets.get(id);
                look = {
                    ...(run && { fontFamily: run.fontFamily && standIn(run.fontFamily, run.bold === true, run.italic === true), fontSize: run.fontSizePx, fontWeight: run.bold ? 700 : 400,
                        italic: run.italic, color: run.color }),
                    background: fill?.kind === 'solid' ? fill.color : undefined,
                    align: primitive.paragraphs[0]?.align,
                    vertical: primitive.anchor === 'center' ? 'middle' : primitive.anchor,
                    lineHeight: line?.height,
                    padding: inset && { left: css(inset.left), top: css(inset.top), right: css(inset.right), bottom: css(inset.bottom) },
                };
            }
            parts.set(id, {
                id, kind, text: words, look: look ?? prior?.look,
                label: excerpt || alt?.title || alt?.description || ('name' in primitive && primitive.name) || id,
                bounds: { x: primitive.x, y: primitive.y, width: primitive.w, height: primitive.h },
            });
        }
        return { parts, width: layout.width, height: layout.height };
    }

    function publishParts() {
        const parts: OfficeParts = { labels, current, shape, thumbnail, drawing };
        for (const listener of partListeners) listener(parts);
    }

    let slideIds: ReadonlyArray<string> = [];

    async function showPart(index: number) {
        const id = slideIds[index];
        if (!id || index === current) return;
        const mount = active;
        if (!mount?.api) throw new PluginError({ code: 'office_viewer_unavailable' });
        if (!await mount.api.goToSlide(index + 1)) return;
        const content = await readDeck(mount.api, id);
        const { parts } = await readParts(mount.api, index, id, content);
        if (active !== mount) return;
        current = index;
        updateOverlay({ parts });
        select();
        publishParts();
    }

    function unmount(mount: MountedDeck) {
        mount.element.remove();
        queueMicrotask(() => mount.root.unmount());
    }

    function dispose() {
        signal.removeEventListener('abort', dispose);
        edition?.abort();
        if (active) unmount(active);
        active = undefined;
        api = undefined;
        partListeners.clear();
        selectionListeners.clear();
        overlayListeners.clear();
    }
    signal.addEventListener('abort', dispose, { once: true });
    let disposed = false;

    return {
        async open(bytes) {
            signal.throwIfAborted();
            if (disposed) throw new DOMException('Office viewer closed', 'AbortError');
            edition?.abort();
            const opening = (edition = new AbortController()).signal;
            const [{ PptxEditor, definePptxPlugin }, fonts] = await Promise.all([
                import('@betteroffice/pptx-react'), import('@betteroffice/fonts'),
            ]);
            opening.throwIfAborted();
            fonts.configureFontCdn({ baseUrl: false, remote: 'off' });
            // The field takes the typeface over by itself once the page has it.
            standIn = wordStandIns(fonts, canRenderFont, () => {}, 'powerpoint');
            api = undefined;
            select();
            // A new file empties the vendor's canvas, so the next edition is drawn beside the one that is seen.
            const element = container.ownerDocument.createElement('div');
            Object.assign(element.style, { position: 'absolute', inset: '0' });
            if (active) {
                element.style.visibility = 'hidden';
                element.inert = true;
            }
            const mount: MountedDeck = { element, root: createRoot(container.appendChild(element)) };
            const initial = current;
            const missingFonts = new Set<string>();
            const plugins = [definePptxPlugin({
                id: 'happier-office', createState: () => null,
                onEvent(next, event) {
                    if (opening.aborted || (event.type !== 'layout-change' && event.type !== 'viewport-change')) return;
                    mount.context = next;
                    if (active !== mount) return;
                    updateOverlay({});
                    if (selected) select(selected);
                },
            })];
            try {
                await new Promise<void>((resolve, reject) => {
                    const abort = () => reject(opening.reason);
                    opening.addEventListener('abort', abort, { once: true });
                    const settle = () => opening.removeEventListener('abort', abort);
                    const fail = (error: unknown) => { settle(); reject(error); };
                    const ready = async (instance: PptxAsyncEditorApi) => {
                        const content = await readDeck(instance);
                        const index = Math.min(current, content.slides.length - 1);
                        // A small slide may have been pressed while this edition was drawn.
                        if (index !== initial) await instance.goToSlide(index + 1);
                        const { parts, width, height } = await readParts(instance, index, content.slides[index].id, content);
                        opening.throwIfAborted();
                        const old = active;
                        active = mount;
                        mount.api = api = instance;
                        slideIds = content.slides.map(slide => slide.id);
                        labels = content.slides.map((slide, i) => slide.title || slide.name || String(i + 1));
                        current = index;
                        shape = width / height;
                        thumbnail = async (index, pixels) => {
                            opening.throwIfAborted();
                            const handle = await instance.handleAsync();
                            const png = await handle.renderPng({ slide: index }, { scale: pixels / width, signal: opening });
                            return new Blob([new Uint8Array(png)], { type: 'image/png' });
                        };
                        drawing = async place => {
                            opening.throwIfAborted();
                            if (place.format !== 'pptx') throw new PluginError({ code: 'office_place_unavailable' });
                            const handle = await instance.handleAsync();
                            // The slide of the place, also when another one shows by now.
                            const slide = await handle.layoutSlide(place.slide);
                            const picture = slide.primitives.find(primitive => primitive.kind === 'image' && primitive.shapeId === place.shapeId);
                            if (picture?.kind !== 'image' || !picture.assetId) throw new PluginError({ code: 'office_place_unavailable' });
                            const { decodePresentationImage, paintSlide } = await import('@betteroffice/pptx');
                            // The engine draws a slide that holds only this picture and is as large as it, turned, with the outline and
                            // shadow around it. So nothing under or over it comes along, and a part outside the real slide isn't lost.
                            const turn = (picture.transform?.rotationDeg ?? 0) * Math.PI / 180;
                            const [across, down] = [Math.abs(Math.cos(turn)), Math.abs(Math.sin(turn))];
                            const { shadow } = picture;
                            // The engine centres an outline on the edge, and blurs a shadow by half its radius three times over.
                            const edge = Math.max(0, picture.stroke?.width ?? 0, ...shadow?.paths?.map(path => path.stroke?.width ?? 0) ?? []);
                            const soft = (shadow?.blur ?? 0) * 1.5;
                            const [scaleX, scaleY] = [shadow?.scaleX ?? 1, shadow?.scaleY ?? 1];
                            const reach = (start: number, size: number, turned: number, scale: number, offset = 0) => {
                                const [low, high] = [start + (size - turned) / 2, start + (size + turned) / 2];
                                return shadow ? [Math.min(low, low * scale + offset - soft), Math.max(high, high * scale + offset + soft)] : [low, high];
                            };
                            const [boxWidth, boxHeight] = [picture.w + edge, picture.h + edge];
                            const [left, right] = reach(picture.x, picture.w, boxWidth * across + boxHeight * down, scaleX, shadow?.dx);
                            const [top, bottom] = reach(picture.y, picture.h, boxWidth * down + boxHeight * across, scaleY, shadow?.dy);
                            const [width, height] = [right - left, bottom - top];
                            const moved = <T extends { x: number; y: number }>(box: T): T => ({ ...box, x: box.x - left, y: box.y - top });
                            const alone = { ...moved(picture), ...(picture.destination ? { destination: moved(picture.destination) } : {}),
                                // A shadow that is larger or smaller than its picture is scaled from the slide's corner, which has moved.
                                ...(shadow ? { shadow: { ...shadow, dx: (shadow.dx ?? 0) + left * (scaleX - 1), dy: (shadow.dy ?? 0) + top * (scaleY - 1) } } : {}) };
                            const canvas = container.ownerDocument.createElement('canvas');
                            canvas.width = Math.max(1, Math.round(width * drawingScale));
                            canvas.height = Math.max(1, Math.round(height * drawingScale));
                            const context = canvas.getContext('2d');
                            if (!context) throw new PluginError({ code: 'office_place_unavailable' });
                            let read = true;
                            await paintSlide(context, { ...slide, width, height, background: undefined, primitives: [alone] }, drawingScale, 1, {
                                resolveImage: async asset => {
                                    const decode = (bytes: Uint8Array) => decodePresentationImage(bytes, 'office_place_unavailable');
                                    try {
                                        return await decode(await handle.mediaBytes(asset)).catch(async error => {
                                            // A Windows drawing (WMF, EMF) is no browser picture; the engine gives it as SVG.
                                            const drawn = await handle.metafileSvg(asset);
                                            if (!drawn) throw error;
                                            return decode(drawn);
                                        });
                                    } catch {
                                        read = false;
                                        return null;
                                    }
                                },
                            });
                            opening.throwIfAborted();
                            if (!read) throw new PluginError({ code: 'office_place_unavailable' });
                            return new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob)
                                : reject(new PluginError({ code: 'office_place_unavailable' })), 'image/png'));
                        };
                        const canvas = element.querySelector<HTMLCanvasElement>(`${stageSelector} canvas`);
                        if (canvas) canvas.style.touchAction = 'auto';
                        element.style.removeProperty('visibility');
                        element.inert = false;
                        if (old) unmount(old);
                        updateOverlay({ parts });
                        publishParts();
                    };
                    mount.root.render(createElement('div', {
                        style: { position: 'absolute', inset: -stageMargin },
                        // The slide canvas is for viewing; only the Office typing controller supplies edits.
                        onPointerDownCapture: (event: MouseEvent) => event.stopPropagation(),
                        onDoubleClickCapture: (event: MouseEvent) => event.stopPropagation(),
                        onContextMenuCapture: (event: MouseEvent) => { event.stopPropagation(); event.preventDefault(); },
                        onDropCapture: (event: MouseEvent) => { event.stopPropagation(); event.preventDefault(); },
                        onClickCapture: click,
                        onKeyDownCapture: (event: KeyboardEvent) => {
                            event.stopPropagation();
                            if (event.key === 'Escape') { event.preventDefault(); select(); }
                        },
                    }, createElement(Overlay, { mount }), createElement<PptxAsyncEditorProps>(PptxEditor, {
                        file: new Uint8Array(bytes), initialSlide: current + 1, style: { height: '100%' }, plugins,
                        showToolbar: false, showSlidePanel: false, showNotes: false, downloadOnSave: false,
                        onSaveRequest: () => false, onLinkClick: (_, event) => event.preventDefault(),
                        async loadFontFace({ family, bold, italic }) {
                            const face = fonts.resolveBundledFamilyFace(family, bold, italic)
                                ?? fonts.resolveMetricCompatFace(family, bold, italic);
                            const available = face && await fonts.bundledFaceInstalled(face);
                            if (!opening.aborted && !available && !missingFonts.has(family)) {
                                missingFonts.add(family);
                                onMissingFonts?.([...missingFonts]);
                            }
                            return null;
                        },
                        onReady: instance => { void ready(instance).then(() => { settle(); resolve(); }, fail); },
                        onError: fail,
                    })));
                });
            } finally {
                if (active !== mount) unmount(mount);
            }
        },
        onSelect(listener) { selectionListeners.add(listener); return () => { selectionListeners.delete(listener); }; },
        clearSelection() { select(); },
        onParts(listener) { partListeners.add(listener); return () => { partListeners.delete(listener); }; },
        showPart,
        async goTo(place: OfficePlace) {
            if (place.format !== 'pptx' || !slideIds[place.slide]) throw new PluginError({ code: 'office_place_unavailable' });
            await showPart(place.slide);
            if (place.shapeId && !overlay.parts.has(place.shapeId)) throw new PluginError({ code: 'office_place_unavailable' });
            select(place.shapeId);
        },
        mark(marks) { updateOverlay({ marks }); },
        read: typing.read,
        relocate: typing.relocate,
        async edit(edit) {
            await typing.edit(edit);
            const instance = editor();
            const opening = edition?.signal;
            const slideId = slideIds[current];
            const content = await readDeck(instance, slideId);
            const { parts } = await readParts(instance, current, slideId, content);
            opening?.throwIfAborted();
            updateOverlay({ parts });
            if (selected) select(selected);
        },
        following: typing.following,
        save: () => editor().save(),
        dispose() { disposed = true; dispose(); },
    };
};
