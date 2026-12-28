/**
 * Where the canvas camera goes: the one owner of fitting frames into the part of the canvas a person can see, and of
 * keeping the selection and comment pins clear of the chrome floating over it (Details drawers, unpinned panels, the
 * phone sheet). Pure: boxes in, a camera out; the canvas measures and calls.
 */

export type DesignCanvasInsets = Readonly<{ left: number; right: number; top: number; bottom: number }>;
export type DesignCanvasCamera = Readonly<{ x: number; y: number; zoom: number }>;
type Box = Readonly<{ x: number; y: number; width: number; height: number }>;

/** Room kept around fitted frames: the sides, and the frame labels above them. */
const FIT = Object.freeze({ side: 48, labels: 56, bottom: 96 });
/** How far a selection is brought inside the visible edge when it is panned clear. */
const CLEAR_MARGIN = 24;

/** Fit the frames (never the Add viewport slot after them) into the visible rect, centred vertically under their labels. */
/** A viewport the phone fit centers: one no wider than a phone screen. */
export function isPhoneDesignViewport(viewport: Readonly<{ width: number }>): boolean {
  return viewport.width <= 480;
}

/**
 * The viewport of one frame the editor acts on (gestures, selection, export): the one the person chose,
 * else the phone-width one the phone fit centers, else the first.
 */
export function preferDesignViewport<T>(
  items: readonly T[],
  viewportOf: (item: T) => Readonly<{ id: string; width: number }>,
  chosenViewportId: string | undefined,
  phoneFit: boolean,
): T | undefined {
  return (chosenViewportId === undefined ? undefined : items.find(item => viewportOf(item).id === chosenViewportId))
    ?? (phoneFit ? items.find(item => isPhoneDesignViewport(viewportOf(item))) : undefined)
    ?? items[0];
}

export function designFitCamera(input: Readonly<{
  box: Readonly<{ width: number; height: number }>;
  insets: DesignCanvasInsets;
  frames: readonly Readonly<{ x: number; y: number; viewport: Readonly<{ width: number; height: number }> }>[];
}>): DesignCanvasCamera {
  const { box, insets, frames } = input;
  const left = Math.min(...frames.map((frame) => frame.x));
  const right = Math.max(...frames.map((frame) => frame.x + frame.viewport.width));
  const top = Math.min(...frames.map((frame) => frame.y));
  const bottom = Math.max(...frames.map((frame) => frame.y + frame.viewport.height));
  const roomWidth = box.width - insets.left - insets.right - FIT.side * 2;
  const roomHeight = box.height - insets.top - insets.bottom - FIT.labels - FIT.bottom;
  const zoom = Math.max(0.02, Math.min(roomWidth / (right - left), roomHeight / (bottom - top), 1));
  const drawnHeight = (bottom - top) * zoom;
  const visibleHeight = box.height - insets.top - insets.bottom;
  return {
    x: insets.left + FIT.side - left * zoom,
    y: insets.top + Math.max(FIT.labels, (visibleHeight - drawnHeight) / 2) - top * zoom,
    zoom,
  };
}

/**
 * Play: the one frame in view at its own size (narrowed to the room's width, never to its height), centred in the
 * visible rect. A frame taller than the canvas keeps its top in view and scrolls with a plain wheel.
 */
export function designPlayCamera(input: Readonly<{
  box: Readonly<{ width: number; height: number }>;
  insets: DesignCanvasInsets;
  frame: Readonly<{ x: number; y: number; viewport: Readonly<{ width: number; height: number }> }>;
}>): DesignCanvasCamera {
  const { box, insets, frame } = input;
  const visibleWidth = box.width - insets.left - insets.right;
  const visibleHeight = box.height - insets.top - insets.bottom;
  const zoom = Math.max(0.02, Math.min(1, (visibleWidth - FIT.side * 2) / frame.viewport.width));
  return {
    x: insets.left + (visibleWidth - frame.viewport.width * zoom) / 2 - frame.x * zoom,
    y: insets.top + Math.max(FIT.side, (visibleHeight - frame.viewport.height * zoom) / 2) - frame.y * zoom,
    zoom,
  };
}

/** The smallest pan that brings a selection (viewport pixels) inside the visible rect; null when it is already clear. */
export function designClearCamera(
  camera: DesignCanvasCamera,
  selection: Box,
  visible: Readonly<{ left: number; top: number; right: number; bottom: number }>,
): DesignCanvasCamera | null {
  const overRight = selection.x + selection.width - visible.right;
  const overLeft = visible.left - selection.x;
  const overBottom = selection.y + selection.height - visible.bottom;
  const overTop = visible.top - selection.y;
  // A selection larger than the visible span on an axis cannot be brought wholly clear on it: when its start edge is
  // out of view that edge comes to the start of the room; when part of it already shows, the camera stays put.
  const spareX = visible.right - visible.left - selection.width;
  const spareY = visible.bottom - visible.top - selection.height;
  const marginX = Math.min(CLEAR_MARGIN, spareX / 2);
  const marginY = Math.min(CLEAR_MARGIN, spareY / 2);
  const startOut = (start: number, from: number, to: number) => start < from || start > to - CLEAR_MARGIN;
  const dx = spareX < 0 ? (startOut(selection.x, visible.left, visible.right) ? visible.left + CLEAR_MARGIN - selection.x : 0)
    : overRight > 0 ? -(overRight + marginX) : overLeft > 0 ? overLeft + marginX : 0;
  const dy = spareY < 0 ? (startOut(selection.y, visible.top, visible.bottom) ? visible.top + CLEAR_MARGIN - selection.y : 0)
    : overBottom > 0 ? -(overBottom + marginY) : overTop > 0 ? overTop + marginY : 0;
  return dx === 0 && dy === 0 ? null : { ...camera, x: camera.x + dx, y: camera.y + dy };
}

/** A comment pin sits at its layer's top-right corner, kept on the frame when the layer runs past the frame's edge. */
export function designPinPoint(anchor: Box, frame: Box): Readonly<{ x: number; y: number }> {
  const pinHeight = 12;
  return {
    x: Math.min(anchor.x + anchor.width, frame.x + frame.width),
    y: Math.max(frame.y, Math.min(anchor.y, frame.y + frame.height - pinHeight)),
  };
}
