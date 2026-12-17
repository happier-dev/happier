import { useEffect, useRef, useState } from 'react';

/** How far outside its scroller a tile already counts as near. */
const NEAR = { rootMargin: '200px' };

/** Calls back once when the tile first comes near the panel's view; a host without observers reads at once. */
export function useFirstSeen(onSeen: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  const seen = useRef(onSeen);
  seen.current = onSeen;
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    if (typeof IntersectionObserver !== 'function') { seen.current(); return; }
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      seen.current();
    }, NEAR);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return ref;
}

/**
 * Whether the tile is near view in its nearest `scroller` now. It turns false again once the tile scrolls away, so
 * what the tile draws can be released. A host without observers always draws.
 */
export function useNearView(scroller: string) {
  const ref = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    if (typeof IntersectionObserver !== 'function') { setNear(true); return; }
    const observer = new IntersectionObserver(entries => {
      const latest = entries[entries.length - 1];
      if (latest) setNear(latest.isIntersecting);
    }, { ...NEAR, root: node.closest(scroller) });
    observer.observe(node);
    return () => observer.disconnect();
  }, [scroller]);
  return { ref, near };
}
