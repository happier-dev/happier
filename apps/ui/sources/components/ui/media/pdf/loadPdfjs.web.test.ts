import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolvePdfjsAssetPaths } from './pdfjsAssets';
import { readPdfBlobBytes } from './loadPdfjs.web';

const boundary = vi.hoisted(() => ({
    version: '6.4.299', worker: { workerSrc: '' }, getDocument: vi.fn((_options: Readonly<Record<string, unknown>>) => ({
        promise: Promise.resolve({ numPages: 1 }), destroy: async () => {},
    })),
}));
// pdf.js is the actual third-party boundary. The loader, admission and lifetime remain real.
vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({ version: boundary.version, GlobalWorkerOptions: boundary.worker, getDocument: boundary.getDocument }));

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('legacy PDF library loading', () => {
    it.each(['', '/app'])('loads versioned assets from export base %j and passes document bytes', async (basePath) => {
        vi.stubEnv('EXPO_BASE_URL', basePath);
        vi.stubGlobal('location', { origin: 'https://app.example' });
        vi.resetModules();
        boundary.getDocument.mockClear();
        const { loadPdfjs, createWebPdfDocumentLoader } = await import('./loadPdfjs.web');
        const library = await loadPdfjs();
        const assets = resolvePdfjsAssetPaths(library.version);
        expect(boundary.worker.workerSrc).toBe(`https://app.example${basePath}/pdfjs/${library.version}/pdf.worker.min.js`);
        for (const path of Object.values(assets)) expect(path.startsWith(`https://app.example${basePath}/pdfjs/${library.version}/`)).toBe(true);
        const loader = await createWebPdfDocumentLoader(() => {});
        await loader.load(new TextEncoder().encode('%PDF-1.7'));
        const options = boundary.getDocument.mock.calls[0]?.[0] as unknown as Record<string, unknown>;
        expect(options).toMatchObject({ cMapUrl: assets.cMapUrl, standardFontDataUrl: assets.standardFontDataUrl,
            wasmUrl: assets.wasmUrl, iccUrl: assets.iccUrl, data: new TextEncoder().encode('%PDF-1.7') });
        expect(options).not.toHaveProperty('url');
        await loader.dispose();
    });
    it('rejects remote PDF requests at the byte reader boundary', async () => {
        await expect(readPdfBlobBytes('https://example.org/private.pdf', new AbortController().signal)).rejects.toThrow('Blob');
    });
});
