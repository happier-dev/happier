/**
 * Web only: rasterises an SVG document through an offscreen canvas. The browser decodes the SVG
 * as an image (no document fonts reach it, so the SVG's own fallbacks apply) and the canvas draws
 * it at `scale` × for a retina-sharp PNG.
 */
export async function svgToPngBytes(svg: string, width: number, height: number, scale = 3): Promise<Uint8Array> {
    const source = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    try {
        const image = new Image();
        await new Promise<void>((resolve, reject) => {
            image.onload = () => resolve();
            image.onerror = () => reject(new Error('The pass image could not be decoded'));
            image.src = source;
        });
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(width * scale);
        canvas.height = Math.round(height * scale);
        const context = canvas.getContext('2d');
        if (!context) throw new Error('No 2D canvas is available');
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
        if (!blob) throw new Error('The canvas produced no PNG');
        return new Uint8Array(await blob.arrayBuffer());
    } finally {
        URL.revokeObjectURL(source);
    }
}
