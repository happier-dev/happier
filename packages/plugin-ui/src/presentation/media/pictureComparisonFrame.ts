/**
 * Where two pictures of the same thing are looked at. Everything is measured in widths of the picture (x and y share
 * one unit), so pictures of different pixel sizes and lengths still meet at the same place.
 */
export type PictureComparisonWindow = Readonly<{ x: number; y: number; width: number; height: number }>;
/** A closer look: its top-left corner and how much of the width it shows. */
export type PictureComparisonLook = Readonly<{ x: number; y: number; width: number }>;
/**
 * A picture on the page: `top` is where it begins when it shows only a part of the page, `screen` how much of a longer
 * page one screen holds.
 */
export type PictureComparisonExtent = Readonly<{ width: number; height: number; top?: number; screen?: number }>;

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), Math.max(min, max));

/** How long the page is that the pictures show, in widths. */
export function pictureComparisonLength(extents: readonly PictureComparisonExtent[]): number {
  return Math.max(0, ...extents.map(({ width, height, top = 0 }) => (top + height) / width)) || 1;
}

/**
 * What a frame of this shape (width over height) shows: exactly the closer look, else all of the page, in the middle of
 * the frame. A page that `scrolls` is as wide as the frame and goes on below it.
 */
export function pictureComparisonWindow(length: number, shape: number, look?: PictureComparisonLook, scrolls = false): PictureComparisonWindow {
  if (look) {
    const height = look.width / shape;
    return { x: clamp(look.x, 0, 1 - look.width), y: clamp(look.y, 0, length - height), width: look.width, height };
  }
  const width = scrolls ? 1 : Math.max(1, length * shape);
  return { x: (1 - width) / 2, y: 0, width, height: scrolls ? length : width / shape };
}
