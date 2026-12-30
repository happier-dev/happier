/**
 * Pointer and wheel gestures for the design canvas, on refs only.
 *
 * Pan and zoom move the camera in the store (one CSS transform on the world); a drag or resize previews on the
 * layer's own node (`translate`, `width`/`height`) and in the live geometry, and reaches the Work once, as one
 * commit when the pointer lifts. Nothing here renders React and nothing calls the server while a pointer moves.
 *
 * Gestures (desktop and touch): Hand and the middle button pan; one finger on empty canvas pans with Select.
 * Two fingers pinch about their midpoint; ctrl/⌘-wheel (and trackpad pinch) zooms about the pointer, a plain wheel
 * pans. With Select, a press selects, a drag from a layer moves it, a drag from a handle resizes it, and a mouse
 * drag from empty canvas draws a marquee. A drag from an on-canvas gradient handle (`data-design-gradient-handle`, U2b.4) previews the
 * gradient on its target and moves the handle nodes in place, then commits the CSS declarations on pointerup.
 */
import {
  createDesignSnapIndex,
  designParentAxes,
  designPositionPatch,
  designSelectionBounds,
  snapDesignBoxIndexed,
  type DesignBox as Box,
  type DesignParentAxes,
  type DesignSnapIndex,
} from './designGestureGeometry.js';
import {
  addDesignGradientStop, designGradientPosition, designMaskGradientCss, designMaskGradientStyles, dragDesignGradient,
  DESIGN_GRADIENT_VECTOR_ATTRIBUTE, followDesignGradient, parseDesignGradient, placeAuthoredDesignGradient, placeDesignGradientHandles,
  orderDesignGradientStops, readDesignGradientTarget, serializeDesignGradient, writeDesignGradientVector,
  type DesignGradient, type DesignGradientHandle, type DesignGradientTarget,
} from './designGradients.js';
import { paintDesignLayerPreview, restoreDesignLayerPreview } from './designLayerPreview.js';
import type {
  DesignCanvasStore,
  DesignViewportRect,
} from './designCanvasStore.js';

export type DesignCanvasCommit = Readonly<{
  changes: readonly Readonly<{ layerId: string; styles: Record<string, string>; attributes?: Record<string, string | null> }>[];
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

type ToolPress = Readonly<{ tool: string; x: number; y: number; layerId: string | null }>;

export type DesignCanvasGestureOptions = Readonly<{
  /** The canvas viewport: receives every pointer and wheel event. */
  viewport: HTMLElement;
  store: DesignCanvasStore;
  /** The layer under a pointer event (through the frame shadow roots), or `null` on empty canvas. */
  hitTest: (event: Event) => string | null;
  /** The node drawn for a layer (to preview a move or resize on). */
  layerElement: (layerId: string) => HTMLElement | SVGElement | null;
  /** A handle press (resize or gradient) starts: later reads address the active placement. */
  beginResize?: () => void;
  /** Effective authored styles for the pressed placement (position, and the gradient properties for U2b.4 handles). */
  selectionMatchesHit?: () => boolean;
  layerStyles?: (layerId: string) => Readonly<Record<string, string>>;
  snapSiblings?: (nodes: readonly Element[]) => readonly Element[];
  canWrite?: () => boolean;
  /** Layers inside a marquee, given in viewport pixels. */
  layersInRect: (rect: DesignViewportRect) => readonly string[];
  onSelect: (layerIds: readonly string[], intent: 'replace' | 'toggle' | 'add') => void;
  onCommit: (commit: DesignCanvasCommit) => void;
  /**
   * Chrome floating over the canvas (the tool pill, menus, panels, popovers): a press there is that chrome's, so the
   * canvas neither captures the pointer (which would take the press's `click` from the control) nor starts a gesture.
   */
  isChrome?: (event: MouseEvent) => boolean;
  /** A press with a tool the canvas does not own (Frame, Text, Draw, Comment), in design pixels. */
  onToolPress?: (press: ToolPress) => void;
}>;

/** Screen pixels a pointer travels before a press becomes a drag. */
const DRAG_SLOP = 3;

function movedPastSlop(start: { startX: number; startY: number }, point: { x: number; y: number }): boolean {
  return Math.hypot(point.x - start.startX, point.y - start.startY) >= DRAG_SLOP;
}

/** Screen pixels within which a sibling edge or center attracts the pointer. */
const SNAP_DISTANCE = 5;
/** Wheel delta → zoom: one notch (100) is about ×1.105, matching a trackpad pinch step. */
const WHEEL_ZOOM_RATE = 0.001;

type Gesture =
  | { kind: 'pan'; lastX: number; lastY: number }
  | { kind: 'pinch'; distance: number; midX: number; midY: number }
  | { kind: 'toolPress'; press: ToolPress; startX: number; startY: number }
  | { kind: 'press'; layerId: string; startX: number; startY: number; replaceOnRelease: boolean }
  | (Manipulation & { kind: 'move' })
  | (Manipulation & { kind: 'resize'; handle: DesignResizeHandle; contentWidth: number; contentHeight: number })
  | { kind: 'marquee'; startX: number; startY: number; moved: boolean; additive: boolean }
  | { kind: 'gradient'; target: Target; effect: DesignGradientTarget; handle: DesignGradientHandle; original: DesignGradient;
      gradient: DesignGradient; css: string | null; handleContainer: ParentNode; editorRoot: ParentNode };

type Target = {
  layerId: string;
  node: HTMLElement | SVGElement;
  base: Box;
  axes?: DesignParentAxes;
  styles: Readonly<Record<string, string>>;
  important: Set<string>;
  original: Map<string, { value: string; priority: string }>;
};

type Manipulation = {
  startX: number;
  startY: number;
  targets: Target[];
  base: Box;
  snapIndex: DesignSnapIndex;
};

export function attachDesignCanvasGestures(
  options: DesignCanvasGestureOptions,
): () => void {
  const { viewport, store } = options;
  const pointers = new Map<number, { x: number; y: number }>();
  let gesture: Gesture | null = null;
  let gestureViewportRect: DOMRect | null = null;

  const local = (event: MouseEvent, rect = gestureViewportRect ?? viewport.getBoundingClientRect()) => ({
    x: event.clientX - rect.left,
    y: event.clientY - rect.top,
  });
  const pointerId = (event: MouseEvent) =>
    (event as PointerEvent).pointerId ?? 1;
  const isTouch = (event: MouseEvent) =>
    (event as PointerEvent).pointerType === 'touch';

  /** A layer's box in design pixels, measured from its drawn node. */
  function measure(node: Element, viewportRect = gestureViewportRect ?? viewport.getBoundingClientRect()): Box {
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

  const canWrite = () => options.canWrite?.() ?? true;

  function manipulation(layerIds: readonly string[], startX: number, startY: number): Manipulation | null {
    const viewportRect = gestureViewportRect ?? viewport.getBoundingClientRect();
    const drawn = layerIds.flatMap(layerId => {
      const node = options.layerElement(layerId);
      return node ? [{ layerId, node }] : [];
    });
    const targets = drawn.filter(({ node }) => !drawn.some(other => other.node !== node && other.node.contains(node)))
      .map(({ layerId, node }): Target => ({
        layerId, node, base: measure(node, viewportRect), axes: designParentAxes(node),
        styles: options.layerStyles?.(layerId) ?? { translate: node.style.translate },
        important: new Set(Array.from(node.style).filter(property => node.style.getPropertyPriority(property) === 'important')),
        original: new Map(),
      }));
    if (!targets.length) return null;
    const siblingNodes = options.snapSiblings?.(targets.map(target => target.node)) ?? [];
    const siblings = siblingNodes.map(node => measure(node, viewportRect));
    return {
      startX, startY, targets, base: designSelectionBounds(targets.map(target => target.base)),
      snapIndex: createDesignSnapIndex(siblings),
    };
  }

  function paintChange(target: Target, styles: Record<string, string>) {
    paintDesignLayerPreview(target.node, styles, target.original);
  }

  function restoreTarget(target: Target) {
    restoreDesignLayerPreview(target.node, target.original);
  }

  function resolve(change: Extract<Gesture, { kind: 'move' | 'resize' }>, dx: number, dy: number, bypass: boolean) {
    const handle = change.kind === 'resize' ? change.handle : undefined;
    const draft = handle ? resizedBox(change.base, handle, dx, dy) : { ...change.base, x: change.base.x + dx, y: change.base.y + dy };
    const snap = bypass ? { x: 0, y: 0, guides: [] } : snapDesignBoxIndexed(draft, change.snapIndex, SNAP_DISTANCE / store.camera().zoom, handle);
    const box = handle ? resizedBox(change.base, handle, dx + snap.x, dy + snap.y)
      : { ...draft, x: draft.x + snap.x, y: draft.y + snap.y };
    const x = box.x - change.base.x;
    const y = box.y - change.base.y;
    const changes = change.targets.map(target => {
      const sizeDelta = change.kind === 'resize'
        ? { width: box.width - change.base.width, height: box.height - change.base.height }
        : undefined;
      const styles = designPositionPatch(target.styles, x, y, target.axes, sizeDelta);
      if (change.kind === 'resize' && sizeDelta) {
        if (sizeDelta.width) styles.width = `${Math.max(1, change.contentWidth + sizeDelta.width)}px`;
        if (sizeDelta.height) styles.height = `${Math.max(1, change.contentHeight + sizeDelta.height)}px`;
      }
      return { layerId: target.layerId, styles };
    });
    return { changes, guides: snap.guides, box, x, y };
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
    if (options.isChrome?.(event) || (event.button !== 0 && event.button !== 1)) return;
    if (pointers.size === 0) gestureViewportRect = viewport.getBoundingClientRect();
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
    const gradientHandle = (event.target as Element | null)?.closest?.('[data-design-gradient-handle], [data-design-gradient-line]');
    if (gradientHandle && tool === 'select') {
      const selected = store.selection();
      const effect = readDesignGradientTarget(gradientHandle);
      if (!effect || selected.length !== 1 || !canWrite()) return;
      if (effect.kind !== 'progressive' && effect.layerId !== selected[0]) return;
      options.beginResize?.();
      const target = manipulation([effect.layerId], point.x, point.y)?.targets[0];
      if (effect.kind === 'progressive' && target && !options.layerElement(selected[0]!)?.contains(target.node)) return;
      const gradient = target && placeAuthoredDesignGradient(parseDesignGradient(
        effect.kind === 'fill' ? target.styles[effect.property] : designMaskGradientCss(target.styles), target.base,
      ), target.node.getAttribute(DESIGN_GRADIENT_VECTOR_ATTRIBUTE), gradientProperty(effect), target.base);
      if (!target || !gradient) return;
      const handle = gradientHandle.getAttribute('data-design-gradient-handle') as DesignGradientHandle | null;
      const handleContainer = gradientHandle.closest('[data-key]') ?? gradientHandle.parentElement ?? viewport;
      const editorRoot = viewport.closest('.dce') ?? viewport.ownerDocument;
      if (handle) {
        gesture = { kind: 'gradient', target, effect, original: gradient, gradient, css: null, handle, handleContainer, editorRoot };
        return;
      }
      // A press on a linear vector's line adds a stop there and drags it; the press alone commits the new stop.
      if (gradient.kind !== 'linear') return;
      const { x, y, zoom } = store.camera();
      const { base } = target;
      const at = designGradientPosition(gradient, {
        x: ((point.x - x) / zoom - base.x) / (base.width || 1), y: ((point.y - y) / zoom - base.y) / (base.height || 1),
      }, base);
      const added = addDesignGradientStop(gradient, at);
      const css = serializeDesignGradient(added.gradient, base);
      gesture = { kind: 'gradient', target, effect, original: gradient, gradient: added.gradient, css, handle: `stop:${added.index}`, handleContainer, editorRoot };
      paintChange(target, gradientStyles(effect, css));
      return;
    }
    const handle = (event.target as Element | null)
      ?.closest?.('[data-design-handle]')
      ?.getAttribute('data-design-handle') as DesignResizeHandle | null;
    const layerId = handle ? null : options.hitTest(event);
    if (
      tool === 'hand' ||
      event.button === 1 ||
      (tool === 'select' && isTouch(event) && layerId === null && !handle)
    ) {
      gesture = { kind: 'pan', lastX: point.x, lastY: point.y };
      return;
    }
    if (tool !== 'select') {
      const { x, y, zoom } = store.camera();
      const press = { tool, x: (point.x - x) / zoom, y: (point.y - y) / zoom, layerId };
      // The first finger could start a pinch. Commit the tool only after a single touch completes a tap.
      if (isTouch(event)) gesture = { kind: 'toolPress', press, startX: point.x, startY: point.y };
      else options.onToolPress?.(press);
      return;
    }
    const selected = store.selection();
    if (handle && selected.length === 1 && canWrite()) {
      options.beginResize?.();
      const target = manipulation(selected, point.x, point.y);
      if (!target) return;
      const style = viewport.ownerDocument.defaultView?.getComputedStyle(target.targets[0]!.node);
      gesture = {
        kind: 'resize', ...target, handle,
        contentWidth: parseFloat(style?.width ?? '') || target.base.width,
        contentHeight: parseFloat(style?.height ?? '') || target.base.height,
      };
      return;
    }
    if (layerId !== null) {
      if (event.shiftKey || event.metaKey) {
        options.onSelect([layerId], 'toggle');
        return;
      }
      const alreadySelected = selected.includes(layerId) && (options.selectionMatchesHit?.() ?? true);
      if (!alreadySelected) options.onSelect([layerId], 'replace');
      gesture = { kind: 'press', layerId, startX: point.x, startY: point.y, replaceOnRelease: alreadySelected && selected.length > 1 };
      return;
    }
    gesture = { kind: 'marquee', startX: point.x, startY: point.y, moved: false, additive: event.shiftKey };
  }

  function onPointerMove(event: MouseEvent) {
    const id = pointerId(event);
    const tracked = pointers.has(id);
    if (!gesture && !tracked) {
      if (event.buttons === 0) store.setHover(options.hitTest(event));
      return;
    }
    const point = local(event);
    if (tracked) pointers.set(id, point);
    if (!gesture) {
      if (event.buttons === 0) store.setHover(options.hitTest(event));
      return;
    }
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
      case 'toolPress':
        if (movedPastSlop(gesture, point)) gesture = null;
        return;
      case 'press': {
        if (!canWrite() || !movedPastSlop(gesture, point)) return;
        const selection = store.selection();
        const move = manipulation(selection.includes(gesture.layerId) ? selection : [gesture.layerId], gesture.startX, gesture.startY);
        if (!move) return;
        gesture = { kind: 'move', ...move };
        paintManipulation(gesture, point, event.altKey);
        return;
      }
      case 'move':
      case 'resize':
        if (canWrite()) paintManipulation(gesture, point, event.altKey);
        else restorePreview();
        return;
      case 'gradient': {
        if (!canWrite()) { restorePreview(); return; }
        const { x, y, zoom } = store.camera();
        const { base } = gesture.target;
        const at = { x: ((point.x - x) / zoom - base.x) / (base.width || 1), y: ((point.y - y) / zoom - base.y) / (base.height || 1) };
        gesture.gradient = dragDesignGradient(gesture.gradient, gesture.handle, at, base);
        // Keep handle indices stable until release; only the painted CSS needs the sorted stops.
        const painted = gesture.gradient.stops === gesture.original.stops ? gesture.gradient
          : { ...gesture.gradient, stops: orderDesignGradientStops(gesture.gradient.stops) };
        gesture.css = serializeDesignGradient(painted, base);
        paintChange(gesture.target, gradientStyles(gesture.effect, gesture.css));
        placeGradientHandles(gesture.effect, gesture.gradient, base, gesture.handleContainer, gesture.editorRoot);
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

  function paintManipulation(change: Extract<Gesture, { kind: 'move' | 'resize' }>, point: { x: number; y: number }, bypass: boolean) {
    const { zoom } = store.camera();
    const next = resolve(change, (point.x - change.startX) / zoom, (point.y - change.startY) / zoom, bypass);
    for (const [index, target] of change.targets.entries()) paintChange(target, next.changes[index]!.styles);
    store.setGuides(next.guides);
    const primary = change.targets[0]!;
    publishGeometry(primary.layerId, change.kind === 'resize' ? next.box : {
      ...primary.base, x: primary.base.x + next.x, y: primary.base.y + next.y,
    });
  }

  /**
   * Moves the drawn handles to `gradient` through the overlay's own placement (`placeDesignGradientHandles`), and the
   * Inspector's angle field, dial and Fill row with them.
   */
  function gradientProperty(effect: DesignGradientTarget) {
    return effect.kind === 'fill' ? effect.property : 'mask-image';
  }

  function gradientStyles(effect: DesignGradientTarget, css: string) {
    return effect.kind === 'fill' ? { [effect.property]: css } : designMaskGradientStyles(css);
  }

  function placeGradientHandles(
    effect: DesignGradientTarget,
    gradient: DesignGradient,
    base: Box,
    handleContainer: ParentNode = viewport,
    editorRoot: ParentNode = viewport.closest('.dce') ?? viewport.ownerDocument,
  ) {
    const { x, y, zoom } = store.camera();
    placeDesignGradientHandles(handleContainer, gradient, { x: x + base.x * zoom, y: y + base.y * zoom, width: base.width * zoom, height: base.height * zoom }, base);
    followDesignGradient(editorRoot, effect.kind === 'fill' ? effect.property : effect.kind, gradient, base);
  }

  function restorePreview() {
    if (gesture?.kind === 'gradient') {
      restoreTarget(gesture.target);
      placeGradientHandles(gesture.effect, gesture.original, gesture.target.base, gesture.handleContainer, gesture.editorRoot);
    }
    if (gesture?.kind === 'move' || gesture?.kind === 'resize') {
      for (const target of gesture.targets) restoreTarget(target);
      const primary = gesture.targets[0]!;
      publishGeometry(primary.layerId, primary.base);
    }
    store.setGuides([]);
  }

  function onPointerUp(event: MouseEvent) {
    if (!pointers.delete(pointerId(event))) return;
    const ended = gesture;
    if (ended?.kind === 'pinch') {
      gesture = pointers.size === 1 ? { kind: 'pan', ...lastPointer() } : null;
      return;
    }
    if (pointers.size > 0) return;
    const point = local(event);
    restorePreview();
    gesture = null;
    gestureViewportRect = null;
    if (!ended) return;
    const { zoom } = store.camera();
    switch (ended.kind) {
      case 'toolPress':
        if (ended.press.tool === store.tool() && !movedPastSlop(ended, point)) options.onToolPress?.(ended.press);
        return;
      case 'press':
        if (ended.replaceOnRelease) options.onSelect([ended.layerId], 'replace');
        return;
      case 'move':
      case 'resize': {
        if (!canWrite() || (point.x === ended.startX && point.y === ended.startY)) return;
        const { changes } = resolve(ended, (point.x - ended.startX) / zoom, (point.y - ended.startY) / zoom, event.altKey);
        const edited = changes.map(({ layerId, styles }, index) => {
          const { important } = ended.targets[index]!;
          return { layerId, styles: Object.fromEntries(Object.entries(styles).map(([property, value]) => [
            property, important.has(property) ? `${value} !important` : value,
          ])) };
        }).filter(({ styles }) => Object.keys(styles).length > 0);
        if (edited.length) options.onCommit({ changes: edited });
        return;
      }
      case 'marquee': {
        store.setMarquee(null);
        const rect = normalizedRect(ended.startX, ended.startY, point.x, point.y);
        options.onSelect(ended.moved ? options.layersInRect(rect) : [], ended.additive ? 'add' : 'replace');
        return;
      }
      case 'gradient': {
        if (!canWrite() || ended.css === null) return;
        const styles = gradientStyles(ended.effect, ended.css);
        const important = Object.keys(styles).some(property => ended.target.important.has(property));
        const vector = ended.target.node.getAttribute(DESIGN_GRADIENT_VECTOR_ATTRIBUTE);
        const nextVector = writeDesignGradientVector(vector, gradientProperty(ended.effect), ended.gradient);
        options.onCommit({ changes: [{ layerId: ended.target.layerId,
          styles: important ? gradientStyles(ended.effect, `${ended.css} !important`) : styles,
          ...(nextVector === vector ? {} : { attributes: { [DESIGN_GRADIENT_VECTOR_ATTRIBUTE]: nextVector } }),
        }] });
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
    if (pointers.size === 0) gestureViewportRect = null;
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
    gestureViewportRect = null;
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
