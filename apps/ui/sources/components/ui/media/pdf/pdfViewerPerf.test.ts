// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPdfCanvasViewer, type PdfCanvasDocument, type PdfTextLayerFactory } from './pdfCanvasViewer';
import { createPdfFindModel } from './pdfFindModel';

describe('PDF viewer & find performance cost contracts (W20-F)', () => {
    const previousObserver = globalThis.IntersectionObserver;

    afterEach(() => {
        globalThis.IntersectionObserver = previousObserver;
        vi.restoreAllMocks();
    });

    it('batches initial mount via a single append and skips offscreen slots on setScale', async () => {
        let observer!: IntersectionObserverCallback;
        globalThis.IntersectionObserver = class {
            constructor(callback: IntersectionObserverCallback) { observer = callback; }
            observe() {}
            unobserve() {}
            takeRecords() { return []; }
            disconnect() {}
            root = null;
            rootMargin = '150%';
            scrollMargin = '0px';
            thresholds = [0];
        };

        const pageCount = 200;
        const documentProxy = {
            numPages: pageCount,
            getPage: async () => ({
                getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
                render: () => ({ promise: Promise.resolve(), cancel: () => {} }),
                getTextContent: async () => ({ items: [] }),
            }),
        } as unknown as PdfCanvasDocument;

        const container = document.createElement('div');
        document.body.appendChild(container);
        const appendSpy = vi.spyOn(container, 'append');
        try {
            const viewer = createPdfCanvasViewer({ container, document: documentProxy, scale: 1 });
            await viewer.ready;
            // All 200 page slots should be inserted in 1 batched DocumentFragment append.
            expect(appendSpy).toHaveBeenCalledTimes(1);
            expect(container.children).toHaveLength(pageCount);

            // Only 2 pages become visible.
            const page1 = container.querySelector('[data-pdf-page="1"]')!;
            const page2 = container.querySelector('[data-pdf-page="2"]')!;
            observer(
                [
                    { target: page1, isIntersecting: true } as IntersectionObserverEntry,
                    { target: page2, isIntersecting: true } as IntersectionObserverEntry,
                ],
                {} as IntersectionObserver,
            );
            await vi.waitFor(() => expect(container.querySelectorAll('canvas')).toHaveLength(2));

            // setScale must only tear down mounted slots (2), never querySelectorAll('canvas') on 198 empty offscreen slots.
            const qsaSpy = vi.spyOn(HTMLElement.prototype, 'querySelectorAll');
            qsaSpy.mockClear();
            viewer.setScale(1.5);
            const canvasQueries = qsaSpy.mock.calls.filter(([selector]) => selector === 'canvas').length;
            expect(canvasQueries).toBeLessThanOrEqual(2);

            viewer.dispose();
        } finally {
            container.remove();
        }
    });

    it('keeps pdfFindModel matches identity stable on non-matching pages and skips unchanged DOM rebuilds in pdfCanvasViewer', async () => {
        let observer!: IntersectionObserverCallback;
        globalThis.IntersectionObserver = class {
            constructor(callback: IntersectionObserverCallback) { observer = callback; }
            observe() {}
            unobserve() {}
            takeRecords() { return []; }
            disconnect() {}
            root = null;
            rootMargin = '150%';
            scrollMargin = '0px';
            thresholds = [0];
        };

        const pageCount = 120;
        const linesPerPage = 25;
        const pageItems = (page: number) => Array.from({ length: linesPerPage }, (_, index) => ({
            str: (page === 2 || page === 90) && index === 5 ? `line-${index} needle here` : `line-${index} ordinary text`,
            hasEOL: true,
        }));

        const documentProxy = {
            numPages: pageCount,
            getPage: async (page: number) => ({
                getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
                render: () => ({ promise: Promise.resolve(), cancel: () => {} }),
                getTextContent: async () => ({ items: pageItems(page) }),
            }),
        } as unknown as PdfCanvasDocument;

        const replaceChildrenCountsByPage = new Map<number, number>();
        const createTextLayer: PdfTextLayerFactory = async (page, _viewport, layerContainer) => {
            const content = await page.getTextContent();
            const pageAttr = Number(layerContainer.parentElement?.dataset.pdfPage ?? 0);
            const textDivs: HTMLElement[] = [];
            return {
                async render() {
                    for (const item of content.items) {
                        if (!('str' in item) || typeof item.str !== 'string') continue;
                        const div = document.createElement('span');
                        div.textContent = item.str;
                        const origReplace = div.replaceChildren.bind(div);
                        div.replaceChildren = (...nodes) => {
                            replaceChildrenCountsByPage.set(pageAttr, (replaceChildrenCountsByPage.get(pageAttr) ?? 0) + 1);
                            origReplace(...nodes);
                        };
                        layerContainer.append(div);
                        textDivs.push(div);
                    }
                },
                cancel() {},
                textDivs,
                items: content.items,
            };
        };

        const container = document.createElement('div');
        document.body.appendChild(container);
        try {
            const viewer = createPdfCanvasViewer({ container, document: documentProxy, scale: 1, createTextLayer });
            await viewer.ready;

            const page1 = container.querySelector('[data-pdf-page="1"]')!;
            const page2 = container.querySelector('[data-pdf-page="2"]')!;
            observer(
                [
                    { target: page1, isIntersecting: true } as IntersectionObserverEntry,
                    { target: page2, isIntersecting: true } as IntersectionObserverEntry,
                ],
                {} as IntersectionObserver,
            );
            await vi.waitFor(() => expect(container.querySelectorAll('.pdf-text-layer span')).toHaveLength(linesPerPage * 2));
            replaceChildrenCountsByPage.clear();

            const model = createPdfFindModel({ reveal: match => viewer.revealMatch(match) });
            model.setDocument(documentProxy);

            let matchesRefChanges = 0;
            let lastMatches = model.getSnapshot().matches;
            const unsubscribe = model.subscribe(() => {
                const snap = model.getSnapshot();
                if (snap.matches !== lastMatches) {
                    matchesRefChanges += 1;
                    lastMatches = snap.matches;
                }
                viewer.setFindMatches(snap.matches, snap.current);
            });

            model.setQuery('needle');
            await model.whenSettled();

            expect(model.status).toEqual({ kind: 'results', current: 1, total: 2, coverage: 'complete' });
            // Only pages with actual matches (page 2 and page 90) + initial clear should produce a new matches array reference (not 120!).
            expect(matchesRefChanges).toBeLessThanOrEqual(4);
            // Page 1 has 0 matches and 0 previous marks: must experience 0 DOM rebuilds.
            expect(replaceChildrenCountsByPage.get(1) ?? 0).toBe(0);
            // Page 2 has 1 matching line out of 25: only the 1 matching span should be rebuilt (not all 25 * 120 = 3,000!).
            expect(replaceChildrenCountsByPage.get(2) ?? 0).toBe(1);
            expect(page2.querySelectorAll('mark[data-pdf-find-match]')).toHaveLength(1);
            expect(page2.querySelectorAll('mark[data-pdf-find-current]')).toHaveLength(1);

            // Clearing find must remove the 1 mark on page 2 and still leave page 1 untouched.
            model.close();
            unsubscribe();
            expect(page2.querySelectorAll('mark')).toHaveLength(0);
            expect(replaceChildrenCountsByPage.get(1) ?? 0).toBe(0);
            expect(replaceChildrenCountsByPage.get(2) ?? 0).toBe(2);

            viewer.dispose();
        } finally {
            container.remove();
        }
    });
});
