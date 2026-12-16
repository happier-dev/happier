import type { Rect } from '../codeEditorTypes';

const OVERLAY_CONTAINERS = '.overlayWidgets, .overflowingOverlayWidgets';

type ElementLike = Readonly<{
  getBoundingClientRect?: () => DOMRect;
  querySelectorAll?: (selectors: string) => ArrayLike<Element>;
}>;

/**
 * The editor's overlay widgets (Find, sticky scroll) painted over its text right now, in window coordinates.
 * A closed Find box is slid above the editor rather than removed, so only a widget that overlaps the editor counts.
 */
export function readMonacoOverlayWidgetRects(
  node: ElementLike | null | undefined,
): Rect[] {
  const bounds = node?.getBoundingClientRect?.();
  const containers = node?.querySelectorAll?.(OVERLAY_CONTAINERS);
  if (!bounds || !containers) return [];
  const rects: Rect[] = [];
  for (const container of Array.from(containers)) {
    for (const widget of Array.from(container.children)) {
      const box = widget.getBoundingClientRect();
      if (
        box.width > 0 &&
        box.height > 0 &&
        box.bottom > bounds.top &&
        box.top < bounds.bottom
      ) {
        rects.push({
          x: box.left,
          y: box.top,
          width: box.width,
          height: box.height,
        });
      }
    }
  }
  return rects;
}

/**
 * Calls `notify` when an overlay widget is added, opens or closes (its own class changes), and again when its slide
 * settles, so chrome anchored to the selection re-reads where the widgets are. Changes inside a widget do not notify;
 * typing in Find notifies only when its root flips `no-results`. Sticky scroll is an overlay widget too, so a
 * selection under its pinned lines also gets the toolbar below. When neither side has room, the Popover's own flip
 * may still put the toolbar back over a widget (accepted).
 */
export function observeMonacoOverlayWidgets(
  node: ElementLike | null,
  notify: () => void,
): { dispose: () => void } {
  const containers: Element[] = Array.from(
    node?.querySelectorAll?.(OVERLAY_CONTAINERS) ?? [],
  );
  const isWidgetRoot = (target: EventTarget | Node | null) =>
    containers.some(
      (container) => (target as Node | null)?.parentNode === container,
    );
  const observer =
    typeof MutationObserver === 'function'
      ? new MutationObserver((records) => {
          if (
            records.some(
              (record) =>
                record.type === 'childList'
                  ? containers.includes(record.target as Element)
                  : isWidgetRoot(record.target),
            )
          )
            notify();
        })
      : null;
  const onTransitionEnd = (event: Event) => {
    if (isWidgetRoot(event.target)) notify();
  };
  for (const container of containers) {
    observer?.observe(container, {
      childList: true,
      subtree: true,
      attributeFilter: ['class'],
    });
    container.addEventListener('transitionend', onTransitionEnd);
  }
  return {
    dispose: () => {
      observer?.disconnect();
      for (const container of containers)
        container.removeEventListener('transitionend', onTransitionEnd);
    },
  };
}
