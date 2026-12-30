// Draws a backdrop as the App draws it: the same code (@happier-dev/brand/atmosphere), away from the page's own thread.
import { ATMOSPHERE_LOOKS, renderBackdrop, resolveParams } from '@happier-dev/brand/atmosphere';

self.onmessage = async ({ data: { id, src, W, H, look, dark, hours: [at, day, evening], horizon, adjust } }) => {
  const image = await createImageBitmap(await (await fetch(src)).blob()), k = Math.max(W / image.width, H / image.height), w = image.width * k, h = image.height * k, top = (H - h) * 0.6;
  const canvas = new OffscreenCanvas(W, H), c = canvas.getContext('2d', { willReadFrequently: true }); c.imageSmoothingQuality = 'high'; c.drawImage(image, (W - w) / 2, top, w, h);
  const to = dark ? evening : day, made = renderBackdrop({
    source: { rgba: c.getImageData(0, 0, W, H).data, w: W, h: H }, look, page: dark ? [19, 17, 17] : [245, 245, 245], theme: dark ? 'dark' : 'light', dpr: 1, adjust,
    params: { ...resolveParams(ATMOSPHERE_LOOKS.find((l) => l.id === look)), strength: 1, mute: dark ? 0.08 : 0.05 }, grade: Math.abs(at - to) > 0.05 ? { from: at, to, hz: (horizon * h + top) / H } : null,
  });
  c.putImageData(new ImageData(made.rgba, W, H), 0, 0); const bitmap = canvas.transferToImageBitmap(); self.postMessage({ id, bitmap }, [bitmap]);
};
