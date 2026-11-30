/** Shared fit owner for rails, tab bars and selection verbs. Placement is already resolved. */
export function resolveHappierBarFit<T extends Readonly<{ id: string; group?: string }>>(
  pinned: readonly T[], explicitOverflow: readonly T[],
  options: Readonly<{
    availableSize: number | null; itemSize: number; separatorSize?: number; reserveOverflowSlot?: boolean;
    overflowBehavior?: 'more' | 'scroll';
    /** Natural whole-bar widths, when labels may give way to glyphs before scrolling. */
    presentation?: Readonly<{ labeledSize: number; glyphSize: number; canHideLabels: boolean }>;
  }>,
): Readonly<{ shown: readonly T[]; overflow: readonly T[]; mode: 'fit' | 'more' | 'scroll'; labels: 'shown' | 'hidden' }> {
  const sizes = [0];
  pinned.forEach((item, index) => sizes.push(sizes[index]! + options.itemSize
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
  let count = pinned.length;
  while (count > 0 && sizes[count]! + options.itemSize > options.availableSize!) count--;
  return { shown: pinned.slice(0, count), overflow: [...pinned.slice(count), ...explicitOverflow], mode: 'more', labels };
}
