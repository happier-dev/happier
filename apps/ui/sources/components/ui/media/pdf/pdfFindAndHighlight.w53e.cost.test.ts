// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPdfCanvasViewer, type PdfCanvasDocument, type PdfTextLayerFactory } from './pdfCanvasViewer';
import { createPdfFindModel, type PdfFindMatch } from './pdfFindModel';

describe('PDF find streaming & text-layer highlight cost contracts (W53-E)', () => {
  const previousObserver = globalThis.IntersectionObserver;

  afterEach(() => {
    globalThis.IntersectionObserver = previousObserver;
    vi.restoreAllMocks();
  });

  it('coalesces rapid matching-page publications in pdfFindModel instead of O(P^2) publish/copy storms', async () => {
    const pageCount = 200;
    const revealed: PdfFindMatch[] = [];
    const model = createPdfFindModel({ reveal: (match) => revealed.push(match) });
    model.setDocument({
      numPages: pageCount,
      getPage: async (page) => ({
        getTextContent: async () => ({
          items: [
            { str: `page ${page} needle one needle two needle three needle four needle five`, hasEOL: true },
          ],
        }),
      }),
    });

    let notifications = 0;
    let matchesRefChanges = 0;
    let lastMatches = model.getSnapshot().matches;
    const unsubscribe = model.subscribe(() => {
      notifications += 1;
      const snap = model.getSnapshot();
      if (snap.matches !== lastMatches) {
        matchesRefChanges += 1;
        lastMatches = snap.matches;
      }
    });

    model.setQuery('needle');
    await model.whenSettled();
    unsubscribe();

    expect(model.status).toEqual({ kind: 'results', current: 1, total: pageCount * 5, coverage: 'complete' });
    expect(model.getSnapshot().matches).toHaveLength(pageCount * 5);
    expect(revealed).toHaveLength(1);
    expect(revealed[0]!.page).toBe(1);
    // Previously published once per matching page (200+ notifications and 200+ array copies).
    expect(matchesRefChanges).toBeLessThanOrEqual(12);
    expect(notifications).toBeLessThanOrEqual(20);
  });

  it('highlights sorted PDF text items in linear O(D+R) time and skips matchesByPage rebuild when only currentMatch steps', async () => {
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

    const linesPerPage = 160;
    const items = Array.from({ length: linesPerPage }, (_, idx) => ({
      str: idx % 2 === 0 ? `line ${idx} needle token needle end` : `line ${idx} plain text without hit`,
      hasEOL: true,
    }));
    const documentProxy = {
      numPages: 100,
      getPage: async () => ({
        getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
        render: () => ({ promise: Promise.resolve(), cancel: () => {} }),
        getTextContent: async () => ({ items }),
      }),
    } as unknown as PdfCanvasDocument;

    const createTextLayer: PdfTextLayerFactory = async (page, _viewport, layerContainer) => {
      const content = await page.getTextContent();
      const textDivs: HTMLElement[] = [];
      return {
        async render() {
          for (const item of content.items) {
            if (!('str' in item) || typeof item.str !== 'string') continue;
            const span = document.createElement('span');
            span.textContent = item.str;
            layerContainer.append(span);
            textDivs.push(span);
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
      observer([{ target: page1, isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
      await vi.waitFor(() => expect(page1.querySelectorAll('.pdf-text-layer span')).toHaveLength(linesPerPage));

      // Build 160 sorted matches on page 1 (2 per even line).
      const rawMatches: PdfFindMatch[] = [];
      let offset = 0;
      for (let i = 0; i < items.length; i += 1) {
        const str = items[i]!.str;
        let idx = str.indexOf('needle');
        while (idx !== -1) {
          rawMatches.push({ page: 1, start: offset + idx, end: offset + idx + 6 });
          idx = str.indexOf('needle', idx + 6);
        }
        offset += str.length + 1;
      }
      expect(rawMatches).toHaveLength(160);

      // Track reads of match objects to prove O(D+R) linear sweep instead of O(D*R) nested scan.
      let rangeStartReads = 0;
      const trackedMatches: PdfFindMatch[] = rawMatches.map((m) => ({
        page: m.page,
        get start() {
          rangeStartReads += 1;
          return m.start;
        },
        end: m.end,
      }));

      viewer.setFindMatches(trackedMatches, trackedMatches[0]!);
      expect(page1.querySelectorAll('mark[data-pdf-find-match]')).toHaveLength(160);
      expect(page1.querySelectorAll('mark[data-pdf-find-current]')).toHaveLength(1);
      // Previously 160 divs * 160 ranges = ~25,600+ start reads. Linear sweep must be <= 1,200.
      expect(rangeStartReads).toBeLessThanOrEqual(1200);

      // Stepping currentMatch with the same matches array must NOT scan all matches or rebuild matchesByPage.
      let arrayIndexReads = 0;
      const proxiedMatches = new Proxy(trackedMatches, {
        get(target, prop, receiver) {
          if (typeof prop === 'string' && /^\d+$/u.test(prop)) arrayIndexReads += 1;
          return Reflect.get(target, prop, receiver);
        },
      });
      viewer.setFindMatches(proxiedMatches, trackedMatches[0]!);
      arrayIndexReads = 0;
      viewer.setFindMatches(proxiedMatches, trackedMatches[1]!);
      expect(arrayIndexReads).toBe(0);
      expect(page1.querySelectorAll('mark[data-pdf-find-current]')).toHaveLength(1);

      viewer.dispose();
    } finally {
      container.remove();
    }
  });
});
