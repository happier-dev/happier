/**
 * Where two pictures of the same thing are looked at. Both are measured in widths of the picture (x and y share one
 * unit), so pictures of different pixel sizes and lengths still meet at the same place.
 */
export type PictureComparisonPlace = Readonly<{ x: number; y: number; width: number; height: number }>;
export type PictureComparisonWindow = Readonly<{ x: number; y: number; width: number; height: number }>;
/**
 * A picture on the page: `top` is where it begins when it shows only a part of the page, `screen` how much of a longer
 * page one screen holds.
 */
export type PictureComparisonExtent = Readonly<{ width: number; height: number; top?: number; screen?: number }>;

/** The place alone would be out of context: this much of its surroundings stays in view. */
const CONTEXT = 1.8;
/** A wide page is looked at in parts no smaller than this share of its width; a narrow one always across. */
const NARROWEST_LOOK = 0.42;
const NARROW_PAGE = 700;

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), Math.max(min, max));

/** How long the page is that both pictures show, in widths. */
export function pictureComparisonLength(extents: readonly PictureComparisonExtent[]): number {
  return Math.max(0, ...extents.map(({ width, height, top = 0 }) => (top + height) / width)) || 1;
}

/** The part of the page in view: all of it, or the surroundings of one place. */
export function pictureComparisonWindow(length: number, place?: PictureComparisonPlace, narrowestShape = 0.8, pageWidth = Infinity): PictureComparisonWindow {
  if (!place) return { x: 0, y: 0, width: 1, height: length };
  const shape = Math.max(1 / length, narrowestShape);
  const width = clamp(Math.max(place.width, place.height * shape) * CONTEXT, pageWidth <= NARROW_PAGE ? 1 : NARROWEST_LOOK, 1);
  const height = width / shape;
  return {
    x: clamp(place.x + place.width / 2 - width / 2, 0, 1 - width),
    y: clamp(place.y + place.height / 2 - height / 2, 0, length - height),
    width,
    height,
  };
}

/** A place given as shares of one picture, on the page both pictures show. */
export function pictureComparisonPlaceOnPage(place: PictureComparisonPlace, picture: PictureComparisonExtent): PictureComparisonPlace {
  const unit = picture.height / picture.width;
  return { x: place.x, y: (picture.top ?? 0) / picture.width + place.y * unit, width: place.width, height: place.height * unit };
}
