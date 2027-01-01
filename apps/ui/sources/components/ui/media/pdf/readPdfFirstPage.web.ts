import { createWebPdfDocumentLoader } from './loadPdfjs.web';

export async function readPdfFirstPage(bytes: Uint8Array, width: number, signal: AbortSignal): Promise<Uint8Array | null> {
    const loader = await createWebPdfDocumentLoader(() => {});
    const cancelLoad = () => { void loader.dispose().catch(() => undefined); };
    signal.addEventListener('abort', cancelLoad, { once: true });
    try {
        signal.throwIfAborted();
        const loaded = await loader.load(bytes);
        if (loaded.status !== 'ready') return null;
        const page = await loaded.document.getPage(1);
        signal.throwIfAborted();
        const viewport = page.getViewport({ scale: width / page.getViewport({ scale: 1 }).width });
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        const context = canvas.getContext('2d');
        if (!context) return null;
        const render = page.render({ canvasContext: context, canvas, viewport });
        const cancelRender = () => render.cancel();
        signal.addEventListener('abort', cancelRender, { once: true });
        try {
            await render.promise;
            signal.throwIfAborted();
            const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve));
            return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
        } finally {
            signal.removeEventListener('abort', cancelRender);
        }
    } finally {
        signal.removeEventListener('abort', cancelLoad);
        await loader.dispose().catch(() => undefined);
    }
}
