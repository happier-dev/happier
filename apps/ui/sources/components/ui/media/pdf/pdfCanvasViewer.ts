import type { PDFPageProxy } from 'pdfjs-dist';
import type { PdfFindMatch } from './pdfFindModel';
import { anchorPdfZoom, clampPdfScale, PDF_ZOOM_MAX, PDF_ZOOM_MIN, PDF_ZOOM_PRESETS, resolvePdfCanvasSize, resolvePdfDoubleTapZoom, type PdfZoom } from './pdfZoom';
import { attachPdfTouchZoom, type PdfTouchPoint } from './pdfTouchZoom';
import { attachWheelZoom } from '../zoom/wheelZoom';
import type { PdfViewPosition } from './pdfViewPosition';
export interface PdfCanvasDocument { readonly numPages: number; getPage(page: number): Promise<Pick<PDFPageProxy, 'getViewport' | 'render' | 'getTextContent'>>; }
type PdfCanvasPage = Awaited<ReturnType<PdfCanvasDocument['getPage']>>;
type Viewport = ReturnType<PdfCanvasPage['getViewport']>;
export interface PdfTextLayerHandle {
    render(): Promise<void>; cancel(): void;
    readonly textDivs: HTMLElement[];
    readonly items: ReadonlyArray<{ str: string; hasEOL?: boolean } | object>;
}
export type PdfTextLayerFactory = (page: PdfCanvasPage, viewport: Viewport, container: HTMLElement) => Promise<PdfTextLayerHandle>;

/** The engine owns only paper slots, canvas/text lifetimes and navigation. Chrome and CSS belong to its wrapper. */
export function createPdfCanvasViewer(input: Readonly<{
    container: HTMLElement; document: PdfCanvasDocument; scale: number;
    signal?: AbortSignal; createTextLayer?: PdfTextLayerFactory;
    onPageChange?(page: number): void; onError?(error: unknown): void;
    onReaderMove?(): void; onLocationChange?(position: PdfViewPosition): void;
    onPagesInit?(pageCount: number): void; onPagesLoaded?(pageCount: number): void;
    /** The scale a wheel, pinch or double tap settled on, and the zoom to remember for it (a double tap back to fit keeps the fit mode). */
    onScaleChange?(scale: number, zoom: PdfZoom): void;
    /** The scale that fits the column; double tap alternates between it and 200%, and a pinch may go down to it. */
    fitScale?(): number;
}>) {
    const { container } = input;
    let disposed = false;
    let scale = input.scale;
    const EMPTY_MATCHES: readonly PdfFindMatch[] = [];
    type PageMatchBucket = { ranges: PdfFindMatch[]; sortedDisjoint: boolean };
    let matchesByPage = new Map<number, PageMatchBucket>();
    let lastMatchesInput: readonly PdfFindMatch[] | null = null;
    let currentMatch: PdfFindMatch | null = null;
    let pendingReveal: PdfFindMatch | null = null;
    const listeners = new AbortController();
    type Slot = {
        page: number; element: HTMLDivElement; visible: boolean; mounted: boolean; pageProxy: PdfCanvasPage | null;
        active: object | null; task: ReturnType<PdfCanvasPage['render']> | null; text: PdfTextLayerHandle | null;
        appliedMatches: readonly PdfFindMatch[]; appliedCurrent: PdfFindMatch | null; markedDivs: Set<HTMLElement>;
        marksByRange: Map<PdfFindMatch, HTMLElement[]>;
    };
    const slots: Slot[] = [];
    const textSlots = new Set<Slot>();
    const slotsByElement = new Map<Element, Slot>();
    const sameMatchRanges = (left: readonly PdfFindMatch[], right: readonly PdfFindMatch[]) => {
        if (left === right) return true;
        if (left.length !== right.length) return false;
        for (let i = 0; i < left.length; i++) if (left[i] !== right[i]) return false;
        return true;
    };
    const release = (slot: Slot) => {
        if (!slot.mounted && !slot.active && !slot.task && !slot.text) return;
        slot.active = null;
        slot.task?.cancel(); slot.task = null;
        slot.text?.cancel(); slot.text = null;
        textSlots.delete(slot);
        if (slot.mounted) {
            for (const canvas of slot.element.querySelectorAll('canvas')) { canvas.width = 0; canvas.height = 0; }
            slot.element.replaceChildren();
            slot.mounted = false;
        }
        slot.appliedMatches = EMPTY_MATCHES;
        slot.appliedCurrent = null;
        slot.markedDivs.clear();
        slot.marksByRange.clear();
    };
    const reveal = () => {
        if (!pendingReveal) return;
        const slot = slots[pendingReveal.page - 1];
        if (!slot) return;
        const mark = slot.element.querySelector<HTMLElement>('[data-pdf-find-current]');
        if (mark) {
            container.scrollTop += mark.getBoundingClientRect().top - container.getBoundingClientRect().top - container.clientHeight / 3;
            pendingReveal = null;
        } else container.scrollTop = slot.element.offsetTop - container.clientHeight / 3;
    };
    const highlight = (slot: Slot) => {
        if (!slot.text) return;
        const bucket = matchesByPage.get(slot.page);
        const ranges = bucket?.ranges ?? EMPTY_MATCHES;
        const sortedDisjoint = bucket?.sortedDisjoint ?? true;
        const slotCurrent = currentMatch !== null && currentMatch.page === slot.page ? currentMatch : null;
        const rangesUnchanged = sameMatchRanges(slot.appliedMatches, ranges);
        if (slot.appliedCurrent === slotCurrent && rangesUnchanged) return;
        if (rangesUnchanged) {
            // Only the active match indicator moved on this already-highlighted page: toggle data-pdf-find-current in O(1).
            if (slot.appliedCurrent) {
                const previousMarks = slot.marksByRange.get(slot.appliedCurrent);
                if (previousMarks) {
                    for (let i = 0; i < previousMarks.length; i += 1) delete previousMarks[i]!.dataset.pdfFindCurrent;
                }
            }
            if (slotCurrent) {
                const nextMarks = slot.marksByRange.get(slotCurrent);
                if (nextMarks) {
                    for (let i = 0; i < nextMarks.length; i += 1) nextMarks[i]!.dataset.pdfFindCurrent = '';
                }
            }
            slot.appliedCurrent = slotCurrent;
            return;
        }
        slot.appliedMatches = ranges;
        slot.appliedCurrent = slotCurrent;
        slot.marksByRange.clear();
        if (ranges.length === 0 && slot.markedDivs.size === 0) return;
        const doc = container.ownerDocument;
        let offset = 0;
        let divIndex = 0;
        let rangeCursor = 0;
        const rangeCount = ranges.length;
        for (const item of slot.text.items) {
            if (!('str' in item) || typeof item.str !== 'string') continue;
            const str = item.str;
            const len = str.length;
            const div = slot.text.textDivs[divIndex++];
            const end = offset + len;
            if (div) {
                if (sortedDisjoint) {
                    while (rangeCursor < rangeCount && ranges[rangeCursor]!.end <= offset) {
                        rangeCursor += 1;
                    }
                    let overlapEnd = rangeCursor;
                    while (overlapEnd < rangeCount && ranges[overlapEnd]!.start < end) {
                        overlapEnd += 1;
                    }
                    if (overlapEnd > rangeCursor && len > 0) {
                        div.replaceChildren();
                        let cursor = 0;
                        for (let r = rangeCursor; r < overlapEnd; r += 1) {
                            const range = ranges[r]!;
                            const start = range.start > offset ? range.start - offset : 0;
                            const stop = range.end < end ? range.end - offset : len;
                            if (start >= stop) continue;
                            div.append(doc.createTextNode(str.slice(cursor, start)));
                            const mark = doc.createElement('mark');
                            mark.dataset.pdfFindMatch = '';
                            if (slotCurrent === range) mark.dataset.pdfFindCurrent = '';
                            mark.textContent = str.slice(start, stop);
                            div.append(mark);
                            let markList = slot.marksByRange.get(range);
                            if (!markList) { markList = []; slot.marksByRange.set(range, markList); }
                            markList.push(mark);
                            cursor = stop;
                        }
                        div.append(doc.createTextNode(str.slice(cursor)));
                        slot.markedDivs.add(div);
                    } else if (slot.markedDivs.has(div)) {
                        div.replaceChildren(doc.createTextNode(str));
                        slot.markedDivs.delete(div);
                    }
                } else {
                    let hasOverlap = false;
                    for (const range of ranges) {
                        if (Math.max(0, range.start - offset) < Math.min(len, range.end - offset)) {
                            hasOverlap = true;
                            break;
                        }
                    }
                    if (hasOverlap) {
                        div.replaceChildren();
                        let cursor = 0;
                        for (const range of ranges) {
                            const start = Math.max(0, range.start - offset);
                            const stop = Math.min(len, range.end - offset);
                            if (start >= stop) continue;
                            div.append(doc.createTextNode(str.slice(cursor, start)));
                            const mark = doc.createElement('mark');
                            mark.dataset.pdfFindMatch = '';
                            if (slotCurrent === range) mark.dataset.pdfFindCurrent = '';
                            mark.textContent = str.slice(start, stop);
                            div.append(mark);
                            let markList = slot.marksByRange.get(range);
                            if (!markList) { markList = []; slot.marksByRange.set(range, markList); }
                            markList.push(mark);
                            cursor = stop;
                        }
                        div.append(doc.createTextNode(str.slice(cursor)));
                        slot.markedDivs.add(div);
                    } else if (slot.markedDivs.has(div)) {
                        div.replaceChildren(doc.createTextNode(str));
                        slot.markedDivs.delete(div);
                    }
                }
            }
            offset = end + ('hasEOL' in item && item.hasEOL ? 1 : 0);
        }
    };
    const render = async (slot: Slot) => {
        if (disposed || !slot.visible || slot.active) return;
        const identity = {}; slot.active = identity;
        try {
            const page = slot.pageProxy ?? await input.document.getPage(slot.page);
            if (disposed || slot.active !== identity) return;
            slot.pageProxy = page;
            const viewport = page.getViewport({ scale });
            slot.element.style.width = `${viewport.width}px`; slot.element.style.height = `${viewport.height}px`;
            const size = resolvePdfCanvasSize({ width: viewport.width, height: viewport.height, devicePixelRatio: container.ownerDocument.defaultView?.devicePixelRatio ?? 1 });
            const canvas = container.ownerDocument.createElement('canvas');
            canvas.className = 'pdf-page-canvas'; canvas.width = size.width; canvas.height = size.height;
            canvas.style.width = `${viewport.width}px`; canvas.style.height = `${viewport.height}px`;
            slot.mounted = true;
            slot.element.append(canvas);
            slot.task = page.render({ canvas, viewport, transform: [size.outputScale, 0, 0, size.outputScale, 0, 0] });
            const painting = slot.task.promise.catch(error => { if (!disposed && slot.active === identity) input.onError?.(error); });
            if (input.createTextLayer) {
                const layer = container.ownerDocument.createElement('div'); layer.className = 'textLayer pdf-text-layer';
                layer.style.setProperty('--total-scale-factor', String(viewport.scale * viewport.userUnit));
                slot.element.append(layer);
                const text = await input.createTextLayer(page, viewport, layer);
                if (disposed || slot.active !== identity) { text.cancel(); return; }
                slot.text = text;
                textSlots.add(slot);
                await text.render();
                if (disposed || slot.active !== identity) return;
                highlight(slot); reveal();
            }
            await painting;
        } catch (error) { if (!disposed && slot.active === identity) input.onError?.(error); }
    };
    const observer = new IntersectionObserver(entries => {
        for (const entry of entries) {
            const slot = slotsByElement.get(entry.target);
            if (!slot) continue;
            slot.visible = entry.isIntersecting;
            if (slot.visible) void render(slot); else release(slot);
        }
    }, { root: container, rootMargin: '150%' });
    const ready = (async () => {
        if (input.signal?.aborted) return;
        const first = await input.document.getPage(1);
        if (disposed) return;
        const viewport = first.getViewport({ scale });
        const fragment = container.ownerDocument.createDocumentFragment();
        for (let page = 1; page <= input.document.numPages; page++) {
            const element = container.ownerDocument.createElement('div'); element.className = 'pdf-page'; element.dataset.pdfPage = String(page);
            element.style.width = `${viewport.width}px`; element.style.height = `${viewport.height}px`;
            const slot: Slot = {
                page, element, visible: false, mounted: false, pageProxy: page === 1 ? first : null, active: null, task: null, text: null,
                appliedMatches: EMPTY_MATCHES, appliedCurrent: null, markedDivs: new Set(), marksByRange: new Map(),
            };
            slots.push(slot); slotsByElement.set(element, slot); fragment.append(element);
        }
        container.append(fragment);
        for (const slot of slots) observer.observe(slot.element);
        input.onPagesInit?.(input.document.numPages);
        input.onPagesLoaded?.(input.document.numPages);
    })();
    const pageAt = (top: number) => {
        let low = 0; let high = slots.length;
        while (low < high) { const mid = Math.floor((low + high) / 2); if (slots[mid]!.element.offsetTop <= top) low = mid + 1; else high = mid; }
        return Math.max(1, low);
    };
    const position = (): PdfViewPosition => {
        const page = pageAt(container.scrollTop);
        return { page, top: Math.max(0, container.scrollTop - (slots[page - 1]?.element.offsetTop ?? 0)), left: Math.max(0, container.scrollLeft) };
    };
    for (const event of ['pointerdown', 'wheel', 'touchstart']) container.addEventListener(event, () => input.onReaderMove?.(), { signal: listeners.signal, passive: true });
    let currentPage = 0;
    // The location is the tab's view memory: report it when a scroll settles, every frame only where the engine has no scrollend.
    const settles = 'onscrollend' in container;
    container.addEventListener('scroll', () => {
        const next = pageAt(container.scrollTop + container.clientHeight / 3);
        if (currentPage !== next) { currentPage = next; input.onPageChange?.(next); }
        if (!settles) input.onLocationChange?.(position());
    }, { signal: listeners.signal, passive: true });
    if (settles) container.addEventListener('scrollend', () => input.onLocationChange?.(position()), { signal: listeners.signal, passive: true });
    const boundedScale = (candidate: number) => clampPdfScale(candidate, input.fitScale?.() ?? PDF_ZOOM_MIN);
    const viewer = {
        ready,
        getViewPosition: position,
        restorePosition(position: PdfViewPosition) { const slot = slots[Math.max(0, Math.min(slots.length - 1, position.page - 1))]; if (slot) { container.scrollTop = slot.element.offsetTop + position.top; container.scrollLeft = position.left; } },
        setScale(next: number, anchor = { x: container.clientWidth / 2, y: container.clientHeight / 2 }) {
            if (disposed || next === scale || !Number.isFinite(next) || next <= 0) return;
            // The page under the anchor keeps its place; read its edge before and after the pages resize.
            const anchored = slots[pageAt(container.scrollTop + anchor.y) - 1]?.element;
            const before = { left: anchored?.offsetLeft ?? 0, top: anchored?.offsetTop ?? 0 };
            const { scrollLeft, scrollTop } = container;
            const ratio = next / scale; scale = next;
            for (const slot of slots) {
                release(slot);
                slot.element.style.width = `${parseFloat(slot.element.style.width) * ratio}px`;
                slot.element.style.height = `${parseFloat(slot.element.style.height) * ratio}px`;
                if (slot.visible) void render(slot);
            }
            const scroll = anchorPdfZoom({ scrollLeft, scrollTop, pointerX: anchor.x, pointerY: anchor.y, ratio,
                before, after: { left: anchored?.offsetLeft ?? 0, top: anchored?.offsetTop ?? 0 } });
            container.scrollLeft = scroll.left; container.scrollTop = scroll.top;
        },
        stepZoom(direction: -1 | 1) {
            if (disposed) return;
            const presets = PDF_ZOOM_PRESETS.filter(preset => direction === 1 ? preset > scale : preset < scale);
            const next = boundedScale(direction === 1 ? presets[0] ?? PDF_ZOOM_MAX : presets[presets.length - 1] ?? 0);
            if (next === scale) return;
            viewer.setScale(next);
            input.onScaleChange?.(next, next);
        },
        setFindMatches(next: readonly PdfFindMatch[], current: PdfFindMatch | null) {
            const previousCurrent = currentMatch;
            currentMatch = current;
            if (next === lastMatchesInput) {
                if (previousCurrent === current) return;
                if (previousCurrent) {
                    const prevSlot = slots[previousCurrent.page - 1];
                    if (prevSlot?.text) highlight(prevSlot);
                }
                if (current && current.page !== previousCurrent?.page) {
                    const nextSlot = slots[current.page - 1];
                    if (nextSlot?.text) highlight(nextSlot);
                }
                return;
            }
            lastMatchesInput = next;
            matchesByPage = new Map();
            for (const match of next) {
                let bucket = matchesByPage.get(match.page);
                if (!bucket) {
                    bucket = { ranges: [match], sortedDisjoint: true };
                    matchesByPage.set(match.page, bucket);
                } else {
                    const prev = bucket.ranges[bucket.ranges.length - 1]!;
                    if (bucket.sortedDisjoint && prev.end > match.start) bucket.sortedDisjoint = false;
                    bucket.ranges.push(match);
                }
            }
            for (const slot of textSlots) highlight(slot);
        },
        revealMatch(match: PdfFindMatch) { pendingReveal = match; reveal(); },
        goToPage(page: number) { const slot = slots[Math.max(0, Math.min(slots.length - 1, Math.floor(page) - 1))]; if (slot) container.scrollTop = slot.element.offsetTop; },
        dispose() { if (disposed) return; disposed = true; observer.disconnect(); listeners.abort(); removeWheel(); removeTouch(); clearPinch(); for (const slot of slots) release(slot); container.replaceChildren(); input.signal?.removeEventListener('abort', viewer.dispose); },
    };
    const removeWheel = attachWheelZoom(container, { plainWheel: () => 'pass', onPan: () => {},
        onZoom: (factor, focal) => {
            const next = boundedScale(scale * factor);
            if (next === scale) return;
            viewer.setScale(next, { x: focal.x + container.clientWidth / 2, y: focal.y + container.clientHeight / 2 });
            input.onScaleChange?.(next, next);
        },
    });
    // A pinch moves the pages with a transform about its focal point and re-renders once at the settled scale.
    const clearPinch = () => { for (const slot of slots) { slot.element.style.transform = ''; slot.element.style.transformOrigin = ''; } };
    const settle = (next: number, zoom: PdfZoom, focal: PdfTouchPoint) => {
        clearPinch();
        if (disposed || Math.abs(next / scale - 1) < 0.005) return;
        viewer.setScale(next, focal);
        input.onScaleChange?.(next, zoom);
    };
    const removeTouch = attachPdfTouchZoom(container, {
        onPinch: (factor, focal) => {
            const shown = boundedScale(scale * factor) / scale;
            for (const slot of slots) {
                if (!slot.visible) continue;
                slot.element.style.transformOrigin = `${container.scrollLeft + focal.x - slot.element.offsetLeft}px ${container.scrollTop + focal.y - slot.element.offsetTop}px`;
                slot.element.style.transform = `scale(${shown})`;
            }
        },
        onPinchEnd: (factor, focal) => { const next = boundedScale(scale * factor); settle(next, next, focal); },
        onPinchCancel: clearPinch,
        onDoubleTap: focal => {
            const fit = input.fitScale?.();
            if (fit === undefined) return;
            const zoom = resolvePdfDoubleTapZoom(scale, fit);
            settle(zoom === 'fit-width' ? fit : zoom, zoom, focal);
        },
    });
    if (input.signal?.aborted) viewer.dispose(); else input.signal?.addEventListener('abort', viewer.dispose, { once: true });
    return viewer;
}
