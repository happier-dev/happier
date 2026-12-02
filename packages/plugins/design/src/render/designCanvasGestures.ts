/**
 * Pointer and wheel gestures for the design canvas, on refs only.
 *
 * Pan and zoom move the camera in the store (one CSS transform on the world); a drag or resize previews on the
 * layer's own node (`translate`, `width`/`height`) and in the live geometry, and reaches the Work once, as one
 * commit when the pointer lifts. Nothing here renders React and nothing calls the server while a pointer moves.
 *
 * Gestures (desktop and touch): the Hand tool, the middle button or one finger on empty canvas pans; two fingers
 * pinch about their midpoint; ctrl/⌘-wheel (and trackpad pinch) zooms about the pointer, a plain wheel pans; with
 * Select, a press selects, a drag from a layer moves it, a drag from a handle resizes it, and a drag from empty
 * canvas draws a marquee.
 */
import type {
  DesignCanvasStore,
  DesignViewportRect,
} from './designCanvasStore.js';

export type DesignCanvasCommit =
  | Readonly<{ kind: 'move'; layerId: string; dx: number; dy: number }>
  | Readonly<{
      kind: 'resize';
      layerId: string;
      width: number;
      height: number;
      dx?: number;
      dy?: number;
    }>;

export type DesignResizeHandle =
  | 'n'
  | 's'
  | 'e'
  | 'w'
  | 'ne'
  | 'nw'
  | 'se'
  | 'sw';

export type DesignCanvasGestureOptions = Readonly<{
  /** The canvas viewport: receives every pointer and wheel event. */
  viewport: HTMLElement;
  store: DesignCanvasStore;
  /** The layer under a pointer event (through the frame shadow roots), or `null` on empty canvas. */
  hitTest: (event: Event) => string | null;
  /** The node drawn for a layer (to preview a move or resize on). */
  layerElement: (layerId: string) => HTMLElement | SVGElement | null;
  /** Layers inside a marquee, given in viewport pixels. */
  layersInRect: (rect: DesignViewportRect) => readonly string[];
  onSelect: (layerIds: readonly string[], additive: boolean) => void;
  onCommit: (commit: DesignCanvasCommit) => void;
  /**
   * Chrome floating over the canvas (the tool pill, menus, panels, popovers): a press there is that chrome's, so the
   * canvas neither captures the pointer (which would take the press's `click` from the control) nor starts a gesture.
   */
  isChrome?: (event: MouseEvent) => boolean;
  /** A press with a tool the canvas does not own (Frame, Text, Draw, Comment), in design pixels. */
  onToolPress?: (
    press: Readonly<{
      tool: string;
      x: number;
      y: number;
      layerId: string | null;
    }>,
  ) => void;
}>;

/** Screen pixels a pointer travels before a press becomes a drag. */
const DRAG_SLOP = 3;
/** Wheel delta → zoom: one notch (100) is about ×1.105, matching a trackpad pinch step. */
const WHEEL_ZOOM_RATE = 0.001;

type Gesture =
  | { kind: 'pan'; lastX: number; lastY: number }
  | { kind: 'pinch'; distance: number; midX: number; midY: number }
  | {
      kind: 'press';
      layerId: string;
      startX: number;
      startY: number;
      additive: boolean;
    }
  | {
      kind: 'move';
      layerId: string;
      startX: number;
      startY: number;
      node: HTMLElement | SVGElement;
      base: Box;
      translate: string;
    }
  | {
      kind: 'resize';
      layerId: string;
      handle: DesignResizeHandle;
      startX: number;
      startY: number;
      node: HTMLElement | SVGElement;
      base: Box;
      width: string;
      height: string;
      translate: string;
    }
  | { kind: 'marquee'; startX: number; startY: number; moved: boolean };

type Box = { x: number; y: number; width: number; height: number };

export function attachDesignCanvasGestures(
  options: DesignCanvasGestureOptions,
): () => void {
  const { viewport, store } = options;
  const pointers = new Map<number, { x: number; y: number }>();
  let gesture: Gesture | null = null;

  const local = (event: MouseEvent) => {
    const rect = viewport.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };
  const pointerId = (event: MouseEvent) =>
    (event as PointerEvent).pointerId ?? 1;
  const isTouch = (event: MouseEvent) =>
    (event as PointerEvent).pointerType === 'touch';

  /** A layer's box in design pixels, measured from its drawn node. */
  function measure(layerId: string, node: Element): Box {
    const viewportRect = viewport.getBoundingClientRect();
    const rect = node.getBoundingClientRect();
    const { x, y, zoom } = store.camera();
    return {
      x: (rect.left - viewportRect.left - x) / zoom,
      y: (rect.top - viewportRect.top - y) / zoom,
      width: rect.width / zoom,
      height: rect.height / zoom,
    };
  }

  function publishGeometry(layerId: string, box: Box) {
    store.setGeometry({ layerId, ...box });
  }

  function startPinch() {
    const [a, b] = [...pointers.values()];
    if (!a || !b) return;
    gesture = {
      kind: 'pinch',
      distance: Math.hypot(b.x - a.x, b.y - a.y) || 1,
      midX: (a.x + b.x) / 2,
      midY: (a.y + b.y) / 2,
    };
  }

  function capture(event: MouseEvent) {
    const id = pointerId(event);
    if (typeof viewport.setPointerCapture === 'function') {
      try {
        viewport.setPointerCapture(id);
      } catch {
        // A pointer that already ended cannot be captured; the gesture still ends on its pointerup.
      }
    }
  }

  function onPointerDown(event: MouseEvent) {
    if (options.isChrome?.(event)) return;
    const point = local(event);
    pointers.set(pointerId(event), point);
    capture(event);
    if (pointers.size === 2) {
      restorePreview();
      store.setMarquee(null);
      startPinch();
      return;
    }
    if (pointers.size > 2) return;

    const tool = store.tool();
    const handle = (event.target as Element | null)
      ?.closest?.('[data-design-handle]')
      ?.getAttribute('data-design-handle') as DesignResizeHandle | null;
    const layerId = handle ? null : options.hitTest(event);
    if (
      tool === 'hand' ||
      event.button === 1 ||
      (isTouch(event) && layerId === null && !handle)
    ) {
      gesture = { kind: 'pan', lastX: point.x, lastY: point.y };
      return;
    }
    if (tool !== 'select') {
      const { x, y, zoom } = store.camera();
      options.onToolPress?.({
        tool,
        x: (point.x - x) / zoom,
        y: (point.y - y) / zoom,
        layerId,
      });
      return;
    }
    const selected = store.selection();
    if (handle && selected.length === 1) {
      const target = selected[0]!;
      const node = options.layerElement(target);
      if (!node) return;
      gesture = {
        kind: 'resize',
        layerId: target,
        handle,
        startX: point.x,
        startY: point.y,
        node,
        base: measure(target, node),
        width: node.style.width,
        height: node.style.height,
        translate: node.style.translate,
      };
      return;
    }
    if (layerId !== null) {
      const additive = event.shiftKey || event.metaKey;
      if (!selected.includes(layerId)) options.onSelect([layerId], additive);
      gesture = {
        kind: 'press',
        layerId,
        startX: point.x,
        startY: point.y,
        additive,
      };
      return;
    }
    gesture = {
      kind: 'marquee',
      startX: point.x,
      startY: point.y,
      moved: false,
    };
  }

  function onPointerMove(event: MouseEvent) {
    const point = local(event);
    const id = pointerId(event);
    if (pointers.has(id)) pointers.set(id, point);
    if (!gesture) {
      if (event.buttons === 0) store.setHover(options.hitTest(event));
      return;
    }
    const { zoom } = store.camera();
    switch (gesture.kind) {
      case 'pan':
        store.panBy(point.x - gesture.lastX, point.y - gesture.lastY);
        gesture.lastX = point.x;
        gesture.lastY = point.y;
        return;
      case 'pinch': {
        const [a, b] = [...pointers.values()];
        if (!a || !b) return;
        const distance = Math.hypot(b.x - a.x, b.y - a.y) || 1;
        const midX = (a.x + b.x) / 2;
        const midY = (a.y + b.y) / 2;
        store.panBy(midX - gesture.midX, midY - gesture.midY);
        store.zoomAt(midX, midY, distance / gesture.distance);
        gesture.distance = distance;
        gesture.midX = midX;
        gesture.midY = midY;
        return;
      }
      case 'press': {
        if (
          Math.hypot(point.x - gesture.startX, point.y - gesture.startY) <
          DRAG_SLOP
        )
          return;
        const node = options.layerElement(gesture.layerId);
        if (!node) return;
        gesture = {
          kind: 'move',
          layerId: gesture.layerId,
          startX: gesture.startX,
          startY: gesture.startY,
          node,
          base: measure(gesture.layerId, node),
          translate: node.style.translate,
        };
        // fall through to paint the first move frame
      }
      // eslint-disable-next-line no-fallthrough
      case 'move': {
        if (gesture.kind !== 'move') return;
        const dx = (point.x - gesture.startX) / zoom;
        const dy = (point.y - gesture.startY) / zoom;
        gesture.node.style.translate = `${dx}px ${dy}px`;
        publishGeometry(gesture.layerId, {
          ...gesture.base,
          x: gesture.base.x + dx,
          y: gesture.base.y + dy,
        });
        return;
      }
      case 'resize': {
        const box = resizedBox(
          gesture.base,
          gesture.handle,
          (point.x - gesture.startX) / zoom,
          (point.y - gesture.startY) / zoom,
        );
        gesture.node.style.width = `${box.width}px`;
        gesture.node.style.height = `${box.height}px`;
        const shiftX = box.x - gesture.base.x;
        const shiftY = box.y - gesture.base.y;
        gesture.node.style.translate =
          shiftX || shiftY ? `${shiftX}px ${shiftY}px` : gesture.translate;
        publishGeometry(gesture.layerId, box);
        return;
      }
      case 'marquee': {
        const rect = normalizedRect(
          gesture.startX,
          gesture.startY,
          point.x,
          point.y,
        );
        if (!gesture.moved && Math.hypot(rect.width, rect.height) < DRAG_SLOP)
          return;
        gesture.moved = true;
        store.setMarquee(rect);
        return;
      }
    }
  }

  function restorePreview() {
    if (gesture?.kind === 'move')
      gesture.node.style.translate = gesture.translate;
    if (gesture?.kind === 'resize') {
      gesture.node.style.width = gesture.width;
      gesture.node.style.height = gesture.height;
      gesture.node.style.translate = gesture.translate;
    }
  }

  function onPointerUp(event: MouseEvent) {
    pointers.delete(pointerId(event));
    const ended = gesture;
    if (ended?.kind === 'pinch') {
      gesture = pointers.size === 1 ? { kind: 'pan', ...lastPointer() } : null;
      return;
    }
    if (pointers.size > 0) return;
    gesture = null;
    if (!ended) return;
    const { zoom } = store.camera();
    const point = local(event);
    switch (ended.kind) {
      case 'press':
        return;
      case 'move': {
        ended.node.style.translate = ended.translate;
        const dx = (point.x - ended.startX) / zoom;
        const dy = (point.y - ended.startY) / zoom;
        if (dx !== 0 || dy !== 0)
          options.onCommit({ kind: 'move', layerId: ended.layerId, dx, dy });
        publishGeometry(ended.layerId, measure(ended.layerId, ended.node));
        return;
      }
      case 'resize': {
        const box = resizedBox(
          ended.base,
          ended.handle,
          (point.x - ended.startX) / zoom,
          (point.y - ended.startY) / zoom,
        );
        ended.node.style.width = ended.width;
        ended.node.style.height = ended.height;
        ended.node.style.translate = ended.translate;
        const dx = box.x - ended.base.x;
        const dy = box.y - ended.base.y;
        options.onCommit({
          kind: 'resize',
          layerId: ended.layerId,
          width: box.width,
          height: box.height,
          ...(dx || dy ? { dx, dy } : {}),
        });
        publishGeometry(ended.layerId, measure(ended.layerId, ended.node));
        return;
      }
      case 'marquee': {
        const rect = store.marquee();
        store.setMarquee(null);
        options.onSelect(
          ended.moved && rect ? options.layersInRect(rect) : [],
          event.shiftKey,
        );
        return;
      }
      case 'pan':
        return;
    }
  }

  function lastPointer() {
    const [remaining] = [...pointers.values()];
    return { lastX: remaining?.x ?? 0, lastY: remaining?.y ?? 0 };
  }

  function onPointerCancel(event: MouseEvent) {
    pointers.delete(pointerId(event));
    restorePreview();
    store.setMarquee(null);
    gesture = null;
  }

  function onPointerLeave() {
    if (!gesture) store.setHover(null);
  }

  function onWheel(event: WheelEvent) {
    // A wheel over a floating panel scrolls that panel; only the bare canvas pans and zooms.
    if (options.isChrome?.(event)) return;
    event.preventDefault();
    if (event.ctrlKey || event.metaKey) {
      const point = local(event);
      store.zoomAt(
        point.x,
        point.y,
        Math.exp(
          -event.deltaY * WHEEL_ZOOM_RATE * (event.deltaMode === 1 ? 33 : 1),
        ),
      );
    } else store.panBy(-event.deltaX, -event.deltaY);
  }

  // WebKit (Safari, and the macOS desktop app's WKWebView) reports a trackpad pinch as gesture events with a running
  // `scale`, not as ctrl-wheel; without these the pinch zooms the whole page instead of the canvas.
  let gestureScale = 1;
  function onGestureStart(event: Event) {
    event.preventDefault();
    gestureScale = 1;
  }
  function onGestureChange(event: Event) {
    event.preventDefault();
    const { scale, clientX, clientY } = event as Event & { scale?: number; clientX?: number; clientY?: number };
    if (typeof scale !== 'number' || !(scale > 0)) return;
    const rect = viewport.getBoundingClientRect();
    store.zoomAt((clientX ?? rect.left + rect.width / 2) - rect.left, (clientY ?? rect.top + rect.height / 2) - rect.top,
      scale / gestureScale);
    gestureScale = scale;
  }

  viewport.addEventListener('pointerdown', onPointerDown);
  viewport.addEventListener('pointermove', onPointerMove);
  viewport.addEventListener('pointerup', onPointerUp);
  viewport.addEventListener('pointercancel', onPointerCancel);
  viewport.addEventListener('pointerleave', onPointerLeave);
  viewport.addEventListener('wheel', onWheel, { passive: false });
  viewport.addEventListener('gesturestart', onGestureStart);
  viewport.addEventListener('gesturechange', onGestureChange);
  return () => {
    viewport.removeEventListener('gesturestart', onGestureStart);
    viewport.removeEventListener('gesturechange', onGestureChange);
    restorePreview();
    gesture = null;
    viewport.removeEventListener('pointerdown', onPointerDown);
    viewport.removeEventListener('pointermove', onPointerMove);
    viewport.removeEventListener('pointerup', onPointerUp);
    viewport.removeEventListener('pointercancel', onPointerCancel);
    viewport.removeEventListener('pointerleave', onPointerLeave);
    viewport.removeEventListener('wheel', onWheel);
  };
}

function normalizedRect(
  ax: number,
  ay: number,
  bx: number,
  by: number,
): DesignViewportRect {
  return {
    x: Math.min(ax, bx),
    y: Math.min(ay, by),
    width: Math.abs(bx - ax),
    height: Math.abs(by - ay),
  };
}

function resizedBox(
  base: Box,
  handle: DesignResizeHandle,
  dx: number,
  dy: number,
): Box {
  let { x, y, width, height } = base;
  if (handle.includes('e')) width = Math.max(1, base.width + dx);
  if (handle.includes('s')) height = Math.max(1, base.height + dy);
  if (handle.includes('w')) {
    width = Math.max(1, base.width - dx);
    x = base.x + base.width - width;
  }
  if (handle.includes('n')) {
    height = Math.max(1, base.height - dy);
    y = base.y + base.height - height;
  }
  return { x, y, width, height };
}
