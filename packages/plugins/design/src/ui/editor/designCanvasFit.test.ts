import { describe, expect, it } from 'vitest';

import { designClearCamera, designFitCamera, designPinPoint, designPlayCamera } from './designCanvasFit.js';

const frame = (x: number, width: number, height: number) => ({ x, y: 0, viewport: { width, height } });

describe('Design canvas fit', () => {
  it('fits the frames into the visible rect, not into the slot after them, and centres them vertically', () => {
    const camera = designFitCamera({
      box: { width: 1000, height: 800 },
      insets: { left: 0, right: 0, top: 0, bottom: 0 },
      frames: [frame(0, 1440, 900), frame(1480, 390, 844)],
    });
    // 1870 design px wide across 1000 - 2 × 48 px of room; the Add viewport slot does not shrink the frames.
    expect(camera.zoom).toBeCloseTo(904 / 1870, 4);
    // Vertically centred in the room under the frame labels.
    const drawnHeight = 900 * camera.zoom;
    expect(camera.y).toBeCloseTo(Math.max(56, (800 - drawnHeight) / 2), 4);
  });

  it('plays one frame centred in the visible rect at its own size, its top in view when it is taller than the canvas', () => {
    // R6 L-R6-1: Play sat the frame left of centre (the page fit starts at the left side) and cut its foot.
    const tall = designPlayCamera({
      box: { width: 1200, height: 700 },
      insets: { left: 0, right: 0, top: 0, bottom: 0 },
      frame: { x: 0, y: 0, viewport: { width: 740, height: 1400 } },
    });
    expect(tall.zoom).toBe(1);
    expect(tall.x + 740 / 2).toBeCloseTo(1200 / 2, 4);
    // Never shrunk to the canvas height: its top stands in view and the rest scrolls with a plain wheel.
    expect(tall.y).toBeGreaterThan(0);
    expect(tall.y).toBeLessThan(700);
    const short = designPlayCamera({
      box: { width: 1200, height: 700 },
      insets: { left: 0, right: 0, top: 0, bottom: 0 },
      frame: { x: 2000, y: 0, viewport: { width: 1440, height: 400 } },
    });
    // A frame wider than the room fits its width, centred both ways.
    expect(short.x + (2000 + 720) * short.zoom).toBeCloseTo(600, 4);
    expect(short.y + 200 * short.zoom).toBeCloseTo(350, 4);
  });

  it('keeps the frames clear of a panel over the canvas', () => {
    const open = designFitCamera({
      box: { width: 1000, height: 800 },
      insets: { left: 0, right: 300, top: 0, bottom: 0 },
      frames: [frame(0, 1280, 800)],
    });
    expect(open.x + 1280 * open.zoom).toBeLessThanOrEqual(1000 - 300);
  });

  it('pans a selection out from under a panel, by the smallest move', () => {
    const visible = { left: 0, top: 0, right: 700, bottom: 800 };
    expect(designClearCamera({ x: 100, y: 50, zoom: 0.5 }, { x: 650, y: 100, width: 120, height: 60 }, visible))
      .toEqual({ x: 100 - (770 - 700 + 24), y: 50, zoom: 0.5 });
    // Taller than the room left above a phone sheet and out of view: its top edge comes to the top of the room.
    expect(designClearCamera({ x: 0, y: 130, zoom: 1 }, { x: 40, y: 600, width: 300, height: 140 }, { left: 0, top: 150, right: 390, bottom: 220 }))
      .toEqual({ x: 0, y: 130 - (600 - 150 - 24) , zoom: 1 });
    // Wider than the room: no sideways pan on every click.
    expect(designClearCamera({ x: 100, y: 50, zoom: 0.5 }, { x: 650, y: 100, width: 900, height: 60 }, visible)).toBeNull();
    // Already clear: the camera stays the person's.
    expect(designClearCamera({ x: 100, y: 50, zoom: 0.5 }, { x: 100, y: 100, width: 120, height: 60 }, visible)).toBeNull();
    // A sheet over the bottom of a phone screen: the selection rises above it.
    expect(designClearCamera({ x: 0, y: 130, zoom: 1 }, { x: 40, y: 600, width: 300, height: 60 }, { left: 0, top: 0, right: 390, bottom: 400 }))
      .toEqual({ x: 0, y: 130 - (660 - 400 + 24), zoom: 1 });
  });

  it('reveals a selection that fits on both axes with less room than the preferred margins', () => {
    const visible = { left: 20, top: 100, right: 720, bottom: 800 };
    const camera = { x: 30, y: 40, zoom: 1 };
    const selection = { x: 70, y: 75, width: 675, height: 700 };
    const revealed = designClearCamera(camera, selection, visible)!;
    const x = selection.x + revealed.x - camera.x;
    const y = selection.y + revealed.y - camera.y;
    expect(x).toBeGreaterThanOrEqual(visible.left);
    expect(x + selection.width).toBeLessThanOrEqual(visible.right);
    expect(y).toBe(visible.top);
    expect(y + selection.height).toBe(visible.bottom);
    expect(designClearCamera(revealed, { ...selection, x, y }, visible)).toBeNull();
  });

  it('keeps a comment pin on its frame when its layer runs past the frame’s visible edge', () => {
    const frameBox = { x: 80, y: 100, width: 240, height: 380 };
    expect(designPinPoint({ x: 100, y: 200, width: 100, height: 40 }, frameBox)).toEqual({ x: 200, y: 200 });
    expect(designPinPoint({ x: 100, y: 640, width: 100, height: 40 }, frameBox)).toEqual({ x: 200, y: 480 - 12 });
    expect(designPinPoint({ x: 100, y: 200, width: 400, height: 40 }, frameBox)).toEqual({ x: 320, y: 200 });
  });
});
