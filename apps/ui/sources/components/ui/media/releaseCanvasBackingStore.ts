type CanvasSurface = { width: number; height: number };

/**
 * Frees a canvas's pixel buffer now. A dropped canvas keeps its buffer until a garbage collection, and on
 * WebKit (desktop) that buffer is a GPU-process surface the JS heap never feels, so the collection does not
 * come: every remount left its full-size buffers behind. Zero size is the platform's own release.
 * (No app runtime imports: the HTML shell's planet bundles it.)
 */
export function releaseCanvasBackingStore(canvas: CanvasSurface | null | undefined, gl?: WebGL2RenderingContext | null): void {
    if (!canvas) return;
    if (gl && !gl.isContextLost()) {
        gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
    if (canvas.width !== 0) canvas.width = 0;
    if (canvas.height !== 0) canvas.height = 0;
}
