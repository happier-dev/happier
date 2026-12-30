/** The offscreen worker only receives the authorized, self-contained output of the Artifact renderer. */
export const ARTIFACT_COVER_PAGE = `<!doctype html><meta charset="utf-8"><script>
(() => {
    const pngPrefix = 'data:image/png;base64,';
    const send = value => window.ReactNativeWebView.postMessage(JSON.stringify(value));
    let drawing = Promise.resolve();
    window.addEventListener('message', event => {
        if (typeof event.data !== 'string') return;
        const { id, frames, width, height, backgroundColor } = JSON.parse(event.data);
        drawing = drawing.then(async () => {
            try {
                const canvas = document.createElement('canvas');
                canvas.width = width;
                canvas.height = height;
                const context = canvas.getContext('2d');
                const aspects = frames.map(({ width, height }) => width / height);
                const total = aspects.reduce((sum, aspect) => sum + aspect, 0);
                const gap = width * 0.025;
                const frameHeight = Math.min(height * 0.78, (width * 0.86 - gap * (frames.length - 1)) / total);
                const y = (height - frameHeight) / 2;
                let x = (width - frameHeight * total - gap * (frames.length - 1)) / 2;
                let painted = false;
                for (const [index, frame] of frames.entries()) {
                    const image = new Image();
                    image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(frame.svg);
                    await image.decode();
                    const frameWidth = frameHeight * aspects[index];
                    context.drawImage(image, x, y, frameWidth, frameHeight);
                    x += frameWidth + gap;
                }
                const pixels = context.getImageData(0, 0, width, height).data;
                for (let i = 3; i < pixels.length; i += 4) {
                    if (pixels[i]) { painted = true; break; }
                }
                context.globalCompositeOperation = 'destination-over';
                context.fillStyle = backgroundColor;
                context.fillRect(0, 0, width, height);
                const data = painted ? canvas.toDataURL('image/png') : '';
                send({ id, png: data.startsWith(pngPrefix) ? data.slice(pngPrefix.length) : null });
            } catch {
                send({ id, png: null });
            }
        });
    });
})();
</script>`;
