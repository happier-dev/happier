import * as React from 'react';

type Rect = Readonly<{ top: number; height: number; width: number }>;

type AnchorNode = Readonly<{
  isConnected: boolean;
  parentElement?: unknown;
  getBoundingClientRect: () => Rect;
}>;

type ScrollerNode = {
  scrollTop: number;
  readonly clientWidth: number;
  readonly clientHeight: number;
  readonly scrollHeight: number;
  getBoundingClientRect: () => Rect & Readonly<{ left: number }>;
  contains: (node: never) => boolean;
  addEventListener: (
    type: string,
    listener: (event?: { target?: unknown }) => void,
    options?: { passive?: boolean },
  ) => void;
  removeEventListener: (
    type: string,
    listener: (event?: { target?: unknown }) => void,
  ) => void;
};

type AnchorWindow = Readonly<{
  requestAnimationFrame: (callback: () => void) => number;
  cancelAnimationFrame: (id: number) => void;
  addEventListener: (type: 'resize', listener: () => void, options?: { passive?: boolean }) => void;
  removeEventListener: (type: 'resize', listener: () => void) => void;
  document: Readonly<{
    activeElement: unknown;
    /** Absent in a DOM without layout hit-testing (jsdom): the anchor then holds the focus or selection only. */
    elementFromPoint?: (x: number, y: number) => unknown;
  }>;
  getSelection?: () => Readonly<{
    rangeCount: number;
    getRangeAt: (index: number) => Readonly<{ startContainer: unknown; getBoundingClientRect: () => Rect }>;
  }> | null;
  ResizeObserver?: new (callback: () => void) => {
    observe: (target: never) => void;
    disconnect: () => void;
  };
}>;

// Rows sampled down the viewport: the top-visible row can be one the new layout replaces, so rows
// below it (then the top row's own containers) are the fallbacks, in reading order.
const PROBE_FRACTIONS = [0, 0.25, 0.5] as const;


/**
 * The selection (or caret) inside the focused element, as an anchor. A focused editor can be taller than its
 * scroller (a long prompt), and its text reflows with the width: the words the person is at, not the editor's
 * top, are then the reading position. The range is live, so its box follows the reflowed text.
 */
function readSelectionAnchor(win: AnchorWindow, focused: unknown): AnchorNode | null {
  const holder = focused as { contains?: (node: unknown) => boolean } | null;
  if (typeof holder?.contains !== 'function') return null;
  // The selection as it is when measured: a caret moved after sampling is still the person's place.
  const currentRange = () => {
    const selection = win.getSelection?.();
    if (!selection || selection.rangeCount === 0) return null;
    const range = selection.getRangeAt(0);
    return range.startContainer !== null && holder.contains!(range.startContainer) ? range : null;
  };
  if (currentRange() === null) return null;
  return {
    get isConnected() {
      const container = currentRange()?.startContainer as { isConnected?: boolean } | undefined;
      return container?.isConnected === true;
    },
    getBoundingClientRect: () => currentRange()?.getBoundingClientRect() ?? { top: 0, height: 0, width: 0 },
  };
}

function isAnchorNode(value: unknown): value is AnchorNode {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as AnchorNode).getBoundingClientRect === 'function'
  );
}

/**
 * Keeps a web scroller's reading position through a relayout that changes its width — a phone ↔ wide
 * recomposition, a pane resize — by holding the focused element (else the top-visible element) at the
 * offset the person last read it at, instead of the raw pixel offset the browser keeps or clamps.
 *
 * Sample on attachment, focus and scrollend; ordinary scrolls only translate the saved offsets with
 * one scrollTop read. Once the width changes the anchors are held through resulting resizes (the
 * recomposed rows can land a frame later). A scroll at the restored scrollTop is its own echo;
 * a completed scroll — the person's or a reveal's — becomes the new reading position.
 */
export function attachWebScrollReadingAnchor(
  input: Readonly<{
    scroller: ScrollerNode;
    content: unknown;
    win: AnchorWindow;
  }>,
): () => void {
  const { scroller, content, win } = input;
  if (win.ResizeObserver === undefined) return () => {};

  type Anchor = Readonly<{ node: AnchorNode; offset: number }>;
  let anchors: readonly Anchor[] = [];
  let width = scroller.clientWidth;
  let observedHeight = scroller.scrollHeight;
  let observedViewportHeight = scroller.clientHeight;
  let relayoutPending = false;
  let readingScrollTop = scroller.scrollTop;
  let scrollOffset = 0;
  let scheduledRestore: number | null = null;
  let resizeFramePending = false;
  const cancelRestore = () => {
    resizeFramePending = false;
    if (scheduledRestore === null) return;
    win.cancelAnimationFrame(scheduledRestore);
    scheduledRestore = null;
  };

  const inside = (node: unknown): node is AnchorNode =>
    node !== scroller && isAnchorNode(node) && scroller.contains(node as never);
  const read = () => {
    cancelRestore();
    readingScrollTop = scroller.scrollTop;
    scrollOffset = 0;
    const active = win.document.activeElement;
    const activeInside = inside(active);
    const hasOverflow = scroller.scrollHeight > scroller.clientHeight;
    // An unscrolled, non-overflowing, unfocused scroller (e.g. a freshly mounted empty composer)
    // has no reading offset to preserve; skipping layout/hit-test queries avoids synchronous
    // forced reflows during mount commits.
    if (readingScrollTop === 0 && !hasOverflow && !activeInside) {
      anchors = [];
      return;
    }
    const viewport = scroller.getBoundingClientRect();
    const nodes: AnchorNode[] = [];
    const add = (node: unknown) => {
      if (inside(node) && !nodes.includes(node)) nodes.push(node);
    };
    if (activeInside) {
      const selectionAnchor = readSelectionAnchor(win, active);
      if (selectionAnchor !== null) nodes.push(selectionAnchor);
      add(active);
    }
    const elementFromPoint = win.document.elementFromPoint;
    const shouldProbePoints =
      typeof elementFromPoint === 'function'
      && viewport.width > 0
      && viewport.height > 0
      && (hasOverflow || readingScrollTop > 0 || nodes.length === 0);
    const hits = !shouldProbePoints ? [] : PROBE_FRACTIONS.map((fraction) =>
      elementFromPoint.call(win.document,
        viewport.left + viewport.width / 2,
        viewport.top + 1 + fraction * viewport.height,
      ),
    );
    hits.forEach(add);
    for (let node = hits[0]; inside(node); node = node.parentElement) add(node);
    anchors = nodes.map((node) => ({
      node,
      offset: node.getBoundingClientRect().top - viewport.top,
    }));
  };
  // The first anchor the current layout still shows; a hidden (display: none) node has no position.
  const heldAnchor = () =>
    anchors.find(({ node }) => {
      if (!node.isConnected) return false;
      const rect = node.getBoundingClientRect();
      return rect.height !== 0 || rect.width !== 0;
    });
  const drift = (anchor: Anchor) =>
    anchor.node.getBoundingClientRect().top -
    scroller.getBoundingClientRect().top -
    anchor.offset - scrollOffset;
  const restore = () => {
    cancelRestore();
    observedHeight = scroller.scrollHeight;
    observedViewportHeight = scroller.clientHeight;
    if (scroller.clientWidth !== width) {
      width = scroller.clientWidth;
      relayoutPending = true;
    }
    if (!relayoutPending) return;
    const anchor = heldAnchor();
    if (anchor === undefined) return;
    const offBy = drift(anchor);
    if (Math.abs(offBy) >= 1) scroller.scrollTop += offBy;
    readingScrollTop = scroller.scrollTop;
  };
  const scheduleRestore = () => {
    if (scheduledRestore !== null) return;
    scheduledRestore = win.requestAnimationFrame(() => {
      scheduledRestore = null;
      resizeFramePending = false;
      if (relayoutPending && scroller.scrollTop !== readingScrollTop) restore();
    });
  };
  const onLayout = () => {
    restore();
    if (!relayoutPending) return;
    // Native layout scroll + scrollend can arrive after ResizeObserver, before the next frame.
    resizeFramePending = true;
    scheduleRestore();
  };
  const onScroll = () => {
    const scrollTop = scroller.scrollTop;
    if (scrollTop === readingScrollTop) return;
    if (relayoutPending) {
      // A relayout whose resize callback has not run yet (a synchronous layout read can clamp first).
      if (scroller.clientWidth !== width || scroller.scrollHeight !== observedHeight
        || scroller.clientHeight !== observedViewportHeight) return restore();
      // If layout metrics already match, defer until the next frame. A completed deliberate
      // scroll cancels this restoration and establishes the new reading position.
      scheduleRestore();
      return;
    }
    scrollOffset += readingScrollTop - scrollTop;
    readingScrollTop = scrollTop;
  };
  const onScrollEnd = () => {
    // A restore's echo must not replace anchors needed by a later recomposition resize.
    if (relayoutPending && (scroller.scrollTop === readingScrollTop || resizeFramePending)) return;
    relayoutPending = false;
    read();
  };
  // A browser can reset scroll before delivering ResizeObserver. Preserve the held reading
  // position from the window's resize notification, before that reset looks like a new scroll.
  const onResize = () => { relayoutPending = true; };
  const onFocus = (event?: { target?: unknown }) => {
    // The field the anchor already holds being refocused by a recomposition is not a new position.
    if (relayoutPending && event?.target === anchors[0]?.node) return;
    relayoutPending = false;
    read();
  };

  read();
  scroller.addEventListener('scroll', onScroll, { passive: true });
  scroller.addEventListener('scrollend', onScrollEnd, { passive: true });
  scroller.addEventListener('focusin', onFocus);
  win.addEventListener('resize', onResize, { passive: true });
  const observer = new win.ResizeObserver(onLayout);
  observer.observe(scroller as never);
  if (content !== null && content !== undefined)
    observer.observe(content as never);

  return () => {
    cancelRestore();
    observer.disconnect();
    scroller.removeEventListener('scroll', onScroll);
    scroller.removeEventListener('scrollend', onScrollEnd);
    scroller.removeEventListener('focusin', onFocus);
    win.removeEventListener('resize', onResize);
  };
}

type WebScrollViewHandle = Readonly<{ getScrollableNode?: () => unknown; getInnerViewNode?: () => unknown }>;

/** Attaches the reading anchor to a react-native-web ScrollView for its life; no-op off web. */
export function useWebScrollReadingAnchor(scrollRef: React.RefObject<WebScrollViewHandle | null>, enabled: boolean): void {
    React.useEffect(() => {
        if (!enabled || typeof window === 'undefined') return;
        const scroller = scrollRef.current?.getScrollableNode?.();
        if (typeof scroller !== 'object' || scroller === null || typeof (scroller as ScrollerNode).addEventListener !== 'function') return;
        return attachWebScrollReadingAnchor({
            scroller: scroller as ScrollerNode,
            content: scrollRef.current?.getInnerViewNode?.() ?? null,
            win: window as unknown as AnchorWindow,
        });
    }, [enabled, scrollRef]);
}
