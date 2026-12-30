// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { parsePdfWebViewMessage, type PdfWebViewMessage } from './pdfNativeBridge';
import { createPdfBridgeFindModel } from './pdfBridgeFindModel';
import { transferPdfToWebView } from './pdfNativeTransfer';

const boundary = vi.hoisted(() => ({ protected: false, asksPassword: false, destroyed: 0, opened: 0, unreadablePage: 0 }));
// The pdf.js library is the genuine boundary. Bridge, document ownership, canvas
// engine, Find extraction and the strict host parser below are the real owners.
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({
    GlobalWorkerOptions: { workerSrc: '' },
    PasswordResponses: { NEED_PASSWORD: 1, INCORRECT_PASSWORD: 2 },
    getDocument: () => {
        boundary.opened++;
        const document = {
            numPages: 3,
            getPage: async (page: number) => ({ getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
                getTextContent: async () => {
                    if (page === boundary.unreadablePage) throw new Error('Unreadable page text');
                    return { items: [{ str: 'retry retry retry' }] };
                },
                render: () => ({ promise: Promise.resolve(), cancel: () => {} }),
            }),
        };
        const result = createDeferred<typeof document>();
        const task = { promise: result.promise, onPassword: undefined as ((answer: (password: string) => void, code: number) => void) | undefined,
            destroy: async () => { boundary.destroyed++; result.reject(new Error('Document closed')); } };
        const reply = (password: string) => {
            if (password === 'reader') result.resolve(document);
            else queueMicrotask(() => task.onPassword?.(reply, 2));
        };
        if (boundary.protected) result.reject(Object.assign(new Error('password'), { name: 'PasswordException' }));
        else if (boundary.asksPassword) queueMicrotask(() => task.onPassword?.(reply, 1));
        else result.resolve(document);
        return task;
    },
    TextLayer: class {
        textDivs: HTMLElement[] = [];
        constructor(private input: { container: HTMLElement; textContentSource: { items: { str: string }[] } }) {}
        async render() { for (const item of this.input.textContentSource.items) { const span = document.createElement('span'); span.textContent = item.str; this.textDivs.push(span); this.input.container.append(span); } }
        cancel() {}
    },
}));

describe('native PDF composed bridge', () => {
    it('assembles slices, counts all pages, clears a replaced document and destroys its worker ownership', async () => {
        vi.stubGlobal('__PDFJS_WORKER_SOURCE__', 'worker source');
        const create = URL.createObjectURL; const revoke = URL.revokeObjectURL;
        URL.createObjectURL = () => 'blob:pdf-test-worker';
        const revoked: string[] = []; URL.revokeObjectURL = value => { revoked.push(value); };
        const previous = globalThis.IntersectionObserver;
        let intersections!: IntersectionObserverCallback;
        let disconnected = false;
        globalThis.IntersectionObserver = class {
            constructor(callback: IntersectionObserverCallback) { intersections = callback; }
            observe() {} unobserve() {} takeRecords() { return []; } disconnect() { disconnected = true; }
            root = null; rootMargin = '150%'; scrollMargin = '0px'; thresholds = [0];
        };
        const messages: PdfWebViewMessage[] = [];
        const find = createPdfBridgeFindModel(script => { Function('window', script)(window); });
        window.ReactNativeWebView = { postMessage: raw => {
            const parsed = parsePdfWebViewMessage(raw, 'pdf-document');
            if (!parsed) throw new Error('Invalid PDF metadata');
            messages.push(parsed);
            find.acceptMessage(parsed);
        } };
        const container = document.createElement('div'); container.id = 'pdf-pages'; document.body.append(container);
        try {
            await import('./pdfWebViewEntry');
            window.__pdfBind('pdf-document');
            const bytes = new TextEncoder().encode('%PDF-1.7');
            await transferPdfToWebView({ sliceBytes: 3, signal: new AbortController().signal,
                source: { getSize: async () => bytes.length, readBase64: async (offset, length) => btoa(String.fromCharCode(...bytes.slice(offset, offset + length))) },
                injectJavaScript: script => { Function('window', script)(window); },
            });
            await vi.waitFor(() => expect(messages).toContainEqual({ type: 'ready', pages: 3 }));
            expect(container.querySelectorAll('canvas')).toHaveLength(0);
            boundary.unreadablePage = 2;
            find.setQuery('missing on readable pages');
            await vi.waitFor(() => expect(find.status).toEqual({ kind: 'results', current: null, total: 0, coverage: 'partialErrors' }));
            find.setQuery('retry');
            await vi.waitFor(() => expect(messages).toContainEqual({ type: 'find', current: 1, total: 6, complete: true, coverage: 'partialErrors' }));
            window.__pdfStep(1); window.__pdfStep(1);
            expect(messages.at(-1)).toEqual({ type: 'find', current: 3, total: 6, complete: true, coverage: 'partialErrors' });
            const page = container.querySelector('[data-pdf-page="1"]')!;
            intersections([{ target: page, isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
            await vi.waitFor(() => expect(container.querySelectorAll('canvas')).toHaveLength(1));
            boundary.protected = true;
            window.__pdfBegin(bytes.length); window.__pdfAppend(btoa(String.fromCharCode(...bytes))); await window.__pdfOpen();
            expect(messages.at(-1)).toEqual({ type: 'state', state: 'protected' });
            expect(container.querySelectorAll('canvas')).toHaveLength(0);
            expect(boundary.destroyed).toBe(2);

            boundary.unreadablePage = 0;
            boundary.protected = false;
            boundary.asksPassword = true;
            messages.length = 0;
            window.__pdfBegin(bytes.length); window.__pdfAppend(btoa(String.fromCharCode(...bytes)));
            const opening = window.__pdfOpen();
            await vi.waitFor(() => expect(messages.at(-1)).toEqual({ type: 'password', reason: 'required' }));
            window.__pdfUnlock('retired-document', 'reader');
            window.__pdfUnlock('pdf-document', 'wrong');
            await vi.waitFor(() => expect(messages.at(-1)).toEqual({ type: 'password', reason: 'incorrect' }));
            window.__pdfUnlock('pdf-document', 'reader');
            await opening;
            await vi.waitFor(() => expect(messages).toContainEqual({ type: 'ready', pages: 3 }));
            expect(container.querySelector('[data-pdf-page="1"]')).not.toBeNull();
            expect(boundary.opened).toBe(3);
            find.setQuery('missing everywhere');
            await vi.waitFor(() => expect(find.status).toEqual({ kind: 'results', current: null, total: 0, coverage: 'complete' }));
            await window.__pdfDispose();
            expect(boundary.destroyed).toBe(3);
            expect(disconnected).toBe(true);
            expect(revoked).toEqual(['blob:pdf-test-worker']);
        } finally {
            await window.__pdfDispose?.(); container.remove(); delete window.ReactNativeWebView;
            globalThis.IntersectionObserver = previous; URL.createObjectURL = create; URL.revokeObjectURL = revoke; vi.unstubAllGlobals();
        }
    });
});
