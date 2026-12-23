import type { ResolveHorizontalScrollEdgeMaskStyleOptions } from '../layout/scrollEdgeMask.js';

/** Shared fit owner for rails, tab bars and selection verbs. Placement is already resolved. */
export function resolveHappierBarFit<T extends Readonly<{ id: string; group?: string }>>(
  pinned: readonly T[], explicitOverflow: readonly T[],
  options: Readonly<{
    availableSize: number | null; itemSize: number; separatorSize?: number; reserveOverflowSlot?: boolean;
    overflowBehavior?: 'more' | 'scroll';
    /** Each pinned item's own extent, gap included, when items differ in width (verbs with words). */
    itemSizes?: readonly number[];
    /** Natural whole-bar widths, when labels may give way to glyphs before scrolling. */
    presentation?: Readonly<{ labeledSize: number; glyphSize: number; canHideLabels: boolean }>;
  }>,
): Readonly<{ shown: readonly T[]; overflow: readonly T[]; mode: 'fit' | 'more' | 'scroll'; labels: 'shown' | 'hidden' }> {
  const sizes = [0];
  pinned.forEach((item, index) => sizes.push(sizes[index]! + (options.itemSizes?.[index] ?? options.itemSize)
    + (index > 0 && item.group !== undefined && pinned[index - 1]!.group !== item.group ? options.separatorSize ?? 0 : 0)));
  const presentation = options.presentation;
  const measured = options.availableSize !== null && options.availableSize > 0;
  const labels = presentation && measured && presentation.labeledSize > 0
    && presentation.labeledSize >= options.availableSize! - 0.5 && presentation.canHideLabels ? 'hidden' : 'shown';
  const naturalSize = presentation
    ? labels === 'hidden' ? presentation.glyphSize : presentation.labeledSize
    : sizes[pinned.length]! + (options.reserveOverflowSlot || explicitOverflow.length > 0 ? options.itemSize : 0);
  const fits = options.availableSize === null || (presentation && (!measured || naturalSize <= 0))
    || naturalSize < options.availableSize + (presentation ? -0.5 : 0) || (!presentation && naturalSize === options.availableSize);
  if (fits || pinned.length === 0) return { shown: pinned, overflow: explicitOverflow, mode: 'fit', labels };
  if (options.overflowBehavior === 'scroll') return { shown: pinned, overflow: explicitOverflow, mode: 'scroll', labels };
  // Around the items: the ⋯, and what a measured bar draws beside them (its ⋯ is already in its natural width when it had one).
  const around = presentation
    ? naturalSize - sizes[pinned.length]! + (explicitOverflow.length > 0 ? 0 : options.itemSize)
    : options.itemSize;
  let count = pinned.length;
  while (count > 0 && sizes[count]! + around > options.availableSize!) count--;
  return { shown: pinned.slice(0, count), overflow: [...pinned.slice(count), ...explicitOverflow], mode: 'more', labels };
}

/** A cut edge keeps at least half an item as a peek; a smaller fragment disappears in the adjacent gap. */
export function resolveHappierBarEdgeMaskOptions(input: Readonly<{
  items: readonly Readonly<{ x: number; width: number }>[];
  viewportWidth: number;
  scrollLeft: number;
  fadeSize: number;
}>): ResolveHorizontalScrollEdgeMaskStyleOptions {
  const options: { fadeSize: number; startClip?: ResolveHorizontalScrollEdgeMaskStyleOptions['startClip'];
    endClip?: ResolveHorizontalScrollEdgeMaskStyleOptions['endClip'] } = { fadeSize: input.fadeSize };
  const { items, viewportWidth, scrollLeft } = input;
  if (!(viewportWidth > 0)) return options;
  for (let index = 0; index < items.length; index++) {
    const item = items[index]!;
    const left = item.x - scrollLeft;
    const right = left + item.width;
    if (left < 0 && right > 0) {
      options.startClip = right < item.width / 2
        ? { clearUntilPx: right, solidFromPx: Math.min(viewportWidth, (items[index + 1]?.x ?? item.x + item.width) - scrollLeft) }
        : { clearUntilPx: 0, solidFromPx: Math.min(input.fadeSize, right / 2) };
    }
    if (left < viewportWidth && right > viewportWidth) {
      const visible = viewportWidth - left;
      const previous = items[index - 1];
      options.endClip = visible < item.width / 2
        ? { solidUntilPx: Math.max(0, previous ? previous.x + previous.width - scrollLeft : left), clearFromPx: Math.max(0, left) }
        : { solidUntilPx: viewportWidth - Math.min(input.fadeSize, visible / 2), clearFromPx: viewportWidth };
    }
  }
  return options;
}
