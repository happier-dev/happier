import { useCallback, useLayoutEffect, useState, type RefObject } from 'react';

/** Rows kept mounted on each side of the viewport, so a fast scroll never shows a gap before the next window. */
const OVERSCAN = 8;

/**
 * The Design chrome's one row window: a long run of equal-sized rows (Layers, Bulk rows, Bulk slides) mounts only the
 * rows its scroller shows plus a little overscan. `extent` is one row's height (or width, along `x`); the caller places
 * each mounted row at `(range.start + index) * extent` inside a spacer as long as all the rows.
 */
export function useDesignRowWindow(
  scrollRef: RefObject<HTMLElement | null>,
  extent: number,
  axis: 'x' | 'y' = 'y',
) {
  const [range, setRange] = useState({ start: 0, count: 40 });
  const onScroll = useCallback(() => {
    const element = scrollRef.current;
    if (!element) return;
    const offset = axis === 'y' ? element.scrollTop : element.scrollLeft;
    const size = axis === 'y' ? element.clientHeight : element.clientWidth;
    const start = Math.max(0, Math.floor(offset / extent) - OVERSCAN);
    const count = Math.ceil(size / extent) + OVERSCAN * 2;
    setRange((current) =>
      current.start === start && current.count === count
        ? current
        : { start, count },
    );
  }, [scrollRef, extent, axis]);
  useLayoutEffect(() => {
    onScroll();
    const element = scrollRef.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(onScroll);
    observer.observe(element);
    return () => observer.disconnect();
  }, [onScroll, scrollRef]);
  return { range, onScroll };
}
